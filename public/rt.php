<?php
// Tiny whitelist proxy for adsb.lol (no CORS header), adsbdb.com and hexdb.io (metadata).
//   ?f=planes&lat=47.5596&lon=7.5886&dist=14   ADS-B positions, dist in nautical miles, cached 5 min.
//   ?f=meta&kind=aircraft&q=4b1a29&call=EZS27KJ  adsbdb aircraft + airline + route in one call.
//   ?f=meta&kind=aircraft&q=G-EZUR            adsbdb aircraft + owner by registration (fallback).
//   ?f=meta&kind=call&q=EZS27KJ               adsbdb airline + route only, cached 24 h.
//   ?f=meta&kind=hex&q=4b1a29                 adsbdb aircraft + owner only, cached 24 h.
//   ?f=meta&kind=hexdb&q=4b1a29               hexdb aircraft details, cached 24 h.
//   ?f=meta&kind=route&q=EZS27KJ              hexdb origin/destination, cached 24 h.
// No API key: the anonymous adsb.lol quota is 500 requests/day/IP. A 5 min cache per
// ~1 km cell plus a daily budget keeps a 60 s client refresh well below it.
// Same pattern as madrid-transit/public/rt.php: stale-while-revalidate with X-Data-Age,
// private state dir outside the webroot, per-client rate limit, strict input validation.

header('X-Content-Type-Options: nosniff');

const IP_LIMIT = 120;      // requests per client per minute
const PLANES_TTL = 300;    // seconds a positions copy is fresh (keeps the keyless quota safe)
const PLANES_STALE = 900;  // seconds a stale copy may be served while it is refreshed
const META_TTL = 86400;    // seconds aircraft metadata is fresh
const META_STALE = 604800; // metadata stays usable for a week when upstream fails
const PLANES_BUDGET = 12;  // positions calls per minute
const META_BUDGET = 90;    // metadata calls per minute (two sources, fallbacks stop early)
const PLANES_DAILY = 420;  // positions calls per day (headroom under 500/day)
const TIMEOUT = 8;         // upstream timeout in seconds

function fail(int $code, string $msg, int $retry = 0): void {
    if (!empty($GLOBALS['bg'])) {
        exit; // the response has already been flushed
    }
    http_response_code($code);
    header('Content-Type: application/json');
    if ($retry > 0) {
        header('Retry-After: ' . $retry);
    }
    echo '{"error":"' . $msg . '"}';
    exit;
}

// Private state (caches, counters, locks) lives outside the webroot.
function state_dir(): string {
    static $dir = null;
    if ($dir === null) {
        $dir = __DIR__ . '/../../cache/planes';
        if (!is_dir($dir)) {
            @mkdir($dir, 0700, true);
        }
        if (!is_dir($dir) || !is_writable($dir)) {
            $dir = sys_get_temp_dir();
        }
    }
    return $dir;
}

function state_file(string $name): string {
    return state_dir() . '/' . $name;
}

// Atomic write: a temp file in the same directory, then rename.
function state_write(string $path, string $data, int $mode): void {
    $tmp = $path . '.' . getmypid();
    $old = umask(0077);
    $ok = file_put_contents($tmp, $data) !== false;
    umask($old);
    if ($ok && chmod($tmp, $mode)) {
        rename($tmp, $path);
    } else {
        @unlink($tmp);
    }
}

// Increments a counter under an exclusive lock; 0 when the state dir is unusable.
function counter_hit(string $name): int {
    $old = umask(0077);
    $fh = @fopen(state_file($name), 'c+');
    umask($old);
    if ($fh === false) {
        return 0;
    }
    $n = 0;
    if (flock($fh, LOCK_EX)) {
        $n = (int) stream_get_contents($fh) + 1;
        rewind($fh);
        ftruncate($fh, 0);
        fwrite($fh, (string) $n);
        fflush($fh);
        flock($fh, LOCK_UN);
    }
    fclose($fh);
    return $n;
}

// Deletes expired state (about 1 in 50 requests): counters and locks after 10 minutes, negative
// entries after 5, and cached answers once they are too old to be served even as stale copies.
function cleanup_state(): void {
    $max_age = [
        'ip' => 600,
        'budget' => 600,
        'lock' => 600,
        'neg' => 300,
        'planes' => PLANES_STALE,
        'meta' => META_STALE,
    ];
    $now = time();
    foreach (@scandir(state_dir()) ?: [] as $n) {
        if (preg_match('/^(ip|budget|lock|neg|planes|meta)-/', $n, $m) !== 1) {
            continue;
        }
        if ((int) @filemtime(state_file($n)) < $now - $max_age[$m[1]]) {
            @unlink(state_file($n));
        }
    }
}

// Only a SHA-256 of IP + minute is stored, never the raw address.
function rate_limit_ip(): void {
    if (random_int(1, 50) === 1) {
        cleanup_state();
    }
    $key = hash('sha256', ($_SERVER['REMOTE_ADDR'] ?? '') . date('YmdHi'));
    if (counter_hit('ip-' . $key) > IP_LIMIT) {
        fail(429, 'too many requests', 30);
    }
}

// Counted right before an upstream call; going over the limit is remembered in $GLOBALS.
function budget_ok(string $name, int $limit): bool {
    if (counter_hit('budget-' . $name . '-' . date('YmdHi')) > $limit) {
        $GLOBALS['over_budget'] = true;
        return false;
    }
    return true;
}

function daily_ok(): bool {
    if (counter_hit('budget-planes-day-' . date('Ymd')) > PLANES_DAILY) {
        $GLOBALS['over_budget'] = true;
        return false;
    }
    return true;
}

function over_budget(): bool {
    return !empty($GLOBALS['over_budget']);
}

// Negative cache for failed metadata lookups, so one bad callsign is not retried endlessly.
function neg_get(string $key): bool {
    return is_file(state_file('neg-' . $key)) && time() - (int) filemtime(state_file('neg-' . $key)) < 300;
}

function neg_set(string $key): void {
    state_write(state_file('neg-' . $key), '1', 0600);
}

// One HTTPS GET to an allowed host: [http status, body or null, timed out].
function fetch_json(string $host, string $url): array {
    if (strpos($url, $host) !== 0) {
        return [0, null, false];
    }
    $GLOBALS['over_budget'] = false;
    $timeout = empty($GLOBALS['bg']) ? TIMEOUT : TIMEOUT + 4;
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => $timeout,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_HTTPHEADER => ['Accept: application/json', 'User-Agent: planes-near-me/1.0'],
        ]);
        $out = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $timedOut = curl_errno($ch) === 28;
        curl_close($ch);
        return [$status, is_string($out) ? $out : null, $timedOut];
    }
    $ctx = stream_context_create(['http' => [
        'timeout' => $timeout,
        'header' => "Accept: application/json\r\nUser-Agent: planes-near-me/1.0\r\n",
    ]]);
    $t0 = microtime(true);
    $out = @file_get_contents($url, false, $ctx);
    $status = 0;
    if (isset($http_response_header[0]) && preg_match('#^HTTP/\S+ (\d{3})#', $http_response_header[0], $m)) {
        $status = (int) $m[1];
    }
    $timedOut = $out === false && microtime(true) - $t0 >= $timeout - 0.5;
    return [$status, $out === false ? null : $out, $timedOut];
}

// Fetches one body into $cache. A failed call keeps an older copy if there is one;
// with no copy it ends the request (or quietly ends a background refresh).
function refresh(string $host, string $url, string $cache, string $budget, ?string $neg, bool $daily): void {
    $stale = is_file($cache);
    if ($neg !== null && neg_get($neg)) {
        if (!$stale) {
            fail(502, 'upstream unavailable');
        }
        return;
    }
    if (!budget_ok($budget, $budget === 'planes' ? PLANES_BUDGET : META_BUDGET) || ($daily && !daily_ok())) {
        if (!$stale) {
            fail(503, 'busy', 30);
        }
        return;
    }
    [$status, $body] = fetch_json($host, $url);
    $json = $body !== null && $body !== '' ? json_decode($body) : null;
    if (($status >= 200 && $status < 300) || ($status === 404 && $neg !== null)) {
        if ($json !== null) {
            state_write($cache, $body, 0600);
            return;
        }
    }
    if ($neg !== null) {
        neg_set($neg);
    }
    if (!$stale) {
        fail(502, 'upstream unavailable');
    }
}

function finish_request_fn(): ?string {
    foreach (['fastcgi_finish_request', 'litespeed_finish_request'] as $fn) {
        if (function_exists($fn)) {
            return $fn;
        }
    }
    return null;
}

// Serve a fresh copy directly; serve a stale one instantly and refresh after flushing
// when the SAPI supports it, otherwise fetch synchronously. Every answer has X-Data-Age.
function serve_swr(string $cache, int $ttl, int $stale_max, callable $fn, string $attribution = ''): void {
    $age = is_file($cache) ? max(0, time() - (int) filemtime($cache)) : null;
    $finish = finish_request_fn();
    $bg = $age !== null && $age >= $ttl && $age < $stale_max && $finish !== null;
    if ($age === null || ($age >= $ttl && !$bg)) {
        $fn();
        clearstatcache(true, $cache);
        $age = is_file($cache) ? max(0, time() - (int) filemtime($cache)) : 0;
    }
    header('Content-Type: application/json');
    header('X-Data-Age: ' . $age);
    header('Cache-Control: ' . ($age < $ttl ? 'public, max-age=' . ($ttl - $age) : 'no-store'));
    if ($attribution !== '') {
        header('X-Data-Attribution: ' . $attribution);
    }
    readfile($cache);
    if (!$bg) {
        exit;
    }
    ignore_user_abort(true);
    $finish();
    $GLOBALS['bg'] = true;
    @set_time_limit(max(30, TIMEOUT + 15));
    $lock = @fopen(state_file('lock-' . basename($cache)), 'c');
    if ($lock !== false && flock($lock, LOCK_EX | LOCK_NB)) {
        $fn();
        flock($lock, LOCK_UN);
    }
    exit;
}

$f = $_GET['f'] ?? '';
if (!is_string($f)) {
    fail(400, 'bad feed');
}
$attribution = '';

if ($f === 'planes') {
    $lat = $_GET['lat'] ?? '';
    $lon = $_GET['lon'] ?? '';
    $dist = $_GET['dist'] ?? '';
    $num = '/^-?(?:\d{1,2})(?:\.\d{1,4})?\z/';
    if (!is_string($lat) || !is_string($lon) || !is_string($dist)
        || preg_match($num, $lat) !== 1 || preg_match($num, $lon) !== 1
        || preg_match('/^\d{1,3}\z/', $dist) !== 1
        || (float) $lat < -90 || (float) $lat > 90
        || (float) $lon < -180 || (float) $lon > 180
        || (int) $dist < 1 || (int) $dist > 100) {
        fail(400, 'bad position');
    }
    // Round before calling upstream: ~1 km is plenty for this list, it keeps coordinates
    // coarse in adsb.lol's keyless logs, and nearby clients share one cache entry.
    $rlat = number_format(round((float) $lat, 2) + 0, 2, '.', '');
    $rlon = number_format(round((float) $lon, 2) + 0, 2, '.', '');
    $host = 'https://api.adsb.lol/';
    $url = $host . 'v2/lat/' . $rlat . '/lon/' . $rlon . '/dist/' . $dist;
    $key = $rlat . '_' . $rlon . '_' . $dist;
    $attribution = 'adsb.lol; ODbL 1.0; https://opendatacommons.org/licenses/odbl/1.0/';
    $cache = state_file('planes-' . $key . '.json');
    $ttl = PLANES_TTL;
    $stale = PLANES_STALE;
    $budget = 'planes';
    $neg = null;
    $daily = true;
} elseif ($f === 'meta') {
    $kind = $_GET['kind'] ?? '';
    $q = $_GET['q'] ?? '';
    $call = $_GET['call'] ?? '';
    $kinds = ['call', 'hex', 'aircraft', 'hexdb', 'route'];
    if (!is_string($kind) || !is_string($q) || !is_string($call) || !in_array($kind, $kinds, true)) {
        fail(400, 'bad metadata query');
    }
    if ($kind === 'call' || $kind === 'route') {
        $valid = preg_match('/^[a-z0-9]{2,12}\z/i', $q) === 1;
    } elseif ($kind === 'hex' || $kind === 'hexdb') {
        $valid = preg_match('/^[0-9a-f]{6}\z/i', $q) === 1;
    } else {
        $valid = preg_match('/^(?:[0-9a-f]{6}|[a-z0-9-]{2,12})\z/i', $q) === 1;
    }
    if (!$valid || ($call !== '' && preg_match('/^[a-z0-9]{2,12}\z/i', $call) !== 1)) {
        fail(400, 'bad metadata query');
    }
    if ($call !== '' && $kind !== 'aircraft') {
        fail(400, 'bad metadata query');
    }
    $attribution = 'adsbdb.com; hexdb.io; PlaneBase/PlanePlotter, Jim Mason, '
        . 'Steve Hibberd, ip2location, Airport-Data';
    $adsbdb = 'https://api.adsbdb.com/';
    $hexdb = 'https://hexdb.io/';
    if ($kind === 'hexdb') {
        $host = $hexdb;
        $url = $host . 'api/v2/aircraft/' . strtoupper($q);
    } elseif ($kind === 'route') {
        $host = $hexdb;
        $url = $host . 'api/v2/routes/' . strtoupper($q);
    } elseif ($kind === 'call') {
        $host = $adsbdb;
        $url = $host . 'v0/callsign/' . strtoupper($q);
    } else {
        $host = $adsbdb;
        // adsbdb accepts either a 24-bit hex or a registration; lowercase hex, upper registration.
        $id = preg_match('/^[0-9a-f]{6}\z/i', $q) === 1 ? strtolower($q) : strtoupper($q);
        $slug = 'aircraft/' . $id;
        if ($call !== '') {
            $slug .= '?callsign=' . strtoupper($call);
        }
        $url = $host . 'v0/' . $slug;
    }
    $key = strtolower($q) . ($call !== '' ? '-' . strtolower($call) : '');
    $cache = state_file('meta-' . $kind . '-' . $key . '.json');
    $ttl = META_TTL;
    $stale = META_STALE;
    $budget = 'meta';
    $neg = $kind . '-' . $key;
    $daily = false;
} else {
    fail(400, 'bad feed');
}

rate_limit_ip();
@set_time_limit(max(30, TIMEOUT + 15));
$refresh = function () use ($host, $url, $cache, $budget, $neg, $daily): void {
    refresh($host, $url, $cache, $budget, $neg, $daily);
};
serve_swr($cache, $ttl, $stale, $refresh, $attribution);
