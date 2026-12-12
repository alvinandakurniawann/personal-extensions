// Nunadrama provider for Nuvio (personal use)
// Drama Korea/China/Jepang subtitle Indonesia (WordPress MuviPro).
// Alur: gateway nunadrama.space -> host aktif (s*.nunadrama.*) ->
// pencarian situs (?s=) -> halaman series (/tv/...) -> link episode
// (/eps/... pola bervariasi: -eps-N-sub-indo, -season-S-episode-E,
// -episode-E) -> iframe tiap server (?player=2..4) -> resolver:
//  - filemoon.* (Byse): GET /api/videos/<code> -> playback AES-256-GCM
//    (key_parts + version memilih 2 potongan kunci) -> sources m3u8.
//    Terverifikasi 12 Des 2026 (Queen of Tears E01).
//  - host p2p (upns/strp2p): GET /api/public/resolve?file1=<hash>
//    (per 12 Des 2026 masih 404 "not found" — dipertahankan bila pulih).
//  - host lain: scan halaman embed (m3u8 plaintext / datas b64 /
//    skrip ter-packer var links) — media Abyss terenkripsi penuh tidak
//    bisa dibuka tanpa menjalankan JS mereka (batasan jujur).
// Judul halaman tontonan diverifikasi cocok dengan judul TMDB sebelum
// stream diterima (anti salah judul). Subtitle: hardsub Indonesia +
// soft id/en FirKaizen bila ada.

const GATEWAY = "https://nunadrama.space";
const FALLBACK_HOSTS = ["https://s1.nunadrama.sbs"];
const TMDB_API_KEY = "b030404650f279792a8d3287232358e3";
const UA = "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise(function (_, rej) { setTimeout(function () { rej(new Error("timeout")); }, ms || 20000); })]);
}
function fetchText(url, referer) {
    return withTimeout(fetch(url, { headers: { "User-Agent": UA, "Referer": referer || GATEWAY + "/" } }).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.text();
    }));
}
function slugify(t) { return String(t || "").toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().replace(/\s+/g, "-"); }
function norm(t) { return String(t || "").toLowerCase().replace(/&[a-z]+;/g, " ").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " "); }

const B64C = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64ToString(input) {
    var str = String(input).replace(/=+$/, "");
    var out = "", bits = 0, val = 0;
    for (var i = 0; i < str.length; i++) {
        var idx = B64C.indexOf(str.charAt(i));
        if (idx < 0) continue;
        val = (val << 6) | idx; bits += 6;
        if (bits >= 8) { bits -= 8; out += String.fromCharCode((val >> bits) & 0xff); }
    }
    try { return decodeURIComponent(escape(out)); } catch (e) { return out; }
}
function b64urlToBytes(s) {
    var str = String(s || "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
    var out = [], bits = 0, val = 0;
    for (var i = 0; i < str.length; i++) {
        var idx = B64C.indexOf(str.charAt(i));
        if (idx < 0) continue;
        val = (val << 6) | idx; bits += 6;
        if (bits >= 8) { bits -= 8; out.push((val >> bits) & 0xff); }
    }
    return out;
}

// ---------- AES-GCM pure-JS (blok AES dari IDLIX + GHASH, pola streamex.js) ----------
function gfMul(a, b) {
    var p = 0;
    for (var i = 0; i < 8; i++) {
        if (b & 1) p ^= a;
        var hi = a & 0x80;
        a = (a << 1) & 0xff;
        if (hi) a ^= 0x1b;
        b >>= 1;
    }
    return p;
}
const SBOX = [];
(function buildSbox() {
    for (var i = 0; i < 256; i++) {
        var inv = 0;
        if (i !== 0) { for (var j = 1; j < 256; j++) { if (gfMul(i, j) === 1) { inv = j; break; } } }
        var s = inv ^ ((inv << 1) | (inv >>> 7)) ^ ((inv << 2) | (inv >>> 6)) ^ ((inv << 3) | (inv >>> 5)) ^ ((inv << 4) | (inv >>> 4)) ^ 0x63;
        SBOX.push(s & 0xff);
    }
})();
const RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36, 0x6c, 0xd8, 0xab, 0x4d];
function aesExpandKey(key) {
    var Nk = key.length / 4, Nr = Nk + 6, w = key.slice();
    for (var n = Nk; n < 4 * (Nr + 1); n++) {
        var temp = [w[4 * (n - 1)], w[4 * (n - 1) + 1], w[4 * (n - 1) + 2], w[4 * (n - 1) + 3]];
        if (n % Nk === 0) temp = [SBOX[temp[1]] ^ RCON[n / Nk - 1], SBOX[temp[2]], SBOX[temp[3]], SBOX[temp[0]]];
        else if (Nk > 6 && n % Nk === 4) temp = [SBOX[temp[0]], SBOX[temp[1]], SBOX[temp[2]], SBOX[temp[3]]];
        for (var k = 0; k < 4; k++) w.push(w[4 * (n - Nk) + k] ^ temp[k]);
    }
    return { w: w, Nr: Nr };
}
function aesEncryptBlock(block, expanded) {
    var w = expanded.w, Nr = expanded.Nr, s = block.slice();
    function addRoundKey(round) { for (var i = 0; i < 16; i++) s[i] ^= w[round * 16 + i]; }
    function subBytes() { for (var i = 0; i < 16; i++) s[i] = SBOX[s[i]]; }
    function shiftRows() {
        var t = s.slice();
        for (var row = 0; row < 4; row++) for (var col = 0; col < 4; col++) s[4 * col + row] = t[4 * ((col + row) % 4) + row];
    }
    function mixColumns() {
        for (var col = 0; col < 4; col++) {
            var i0 = 4 * col, a0 = s[i0], a1 = s[i0 + 1], a2 = s[i0 + 2], a3 = s[i0 + 3];
            s[i0] = gfMul(a0, 2) ^ gfMul(a1, 3) ^ a2 ^ a3;
            s[i0 + 1] = a0 ^ gfMul(a1, 2) ^ gfMul(a2, 3) ^ a3;
            s[i0 + 2] = a0 ^ a1 ^ gfMul(a2, 2) ^ gfMul(a3, 3);
            s[i0 + 3] = gfMul(a0, 3) ^ a1 ^ a2 ^ gfMul(a3, 2);
        }
    }
    addRoundKey(0);
    for (var round = 1; round < Nr; round++) { subBytes(); shiftRows(); mixColumns(); addRoundKey(round); }
    subBytes(); shiftRows(); addRoundKey(Nr);
    return s;
}
function gf128Mul(x, y) {
    var z = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0], v = y.slice();
    for (var i = 0; i < 128; i++) {
        if ((x[i >> 3] >> (7 - (i & 7))) & 1) for (var j = 0; j < 16; j++) z[j] ^= v[j];
        var lsb = v[15] & 1;
        for (var k = 15; k > 0; k--) v[k] = ((v[k] >>> 1) | ((v[k - 1] & 1) << 7)) & 0xff;
        v[0] = v[0] >>> 1;
        if (lsb) v[0] ^= 0xe1;
    }
    return z;
}
function ghash(H, data) {
    var Y = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
    for (var off = 0; off < data.length; off += 16) {
        for (var i = 0; i < 16; i++) Y[i] ^= (data[off + i] || 0);
        Y = gf128Mul(Y, H);
    }
    return Y;
}
function inc32(ctr) {
    var out = ctr.slice();
    var n = (((out[12] << 24) | (out[13] << 16) | (out[14] << 8) | out[15]) >>> 0) + 1;
    n = n >>> 0;
    out[12] = (n >>> 24) & 0xff; out[13] = (n >>> 16) & 0xff; out[14] = (n >>> 8) & 0xff; out[15] = n & 0xff;
    return out;
}
// key: byte[], iv: byte[12], payload: ciphertext||tag(16) -> plaintext byte[]
function aesGcmDecrypt(key, iv, payload) {
    if (payload.length < 16) throw new Error("payload too short");
    var tag = payload.slice(payload.length - 16);
    var ct = payload.slice(0, payload.length - 16);
    var expanded = aesExpandKey(key);
    var H = aesEncryptBlock([0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0], expanded);
    var J0 = iv.concat([0, 0, 0, 1]);
    var lenBlock = [0,0,0,0,0,0,0,0];
    var ctBits = ct.length * 8;
    for (var i = 7; i >= 0; i--) lenBlock.push(Math.floor(ctBits / Math.pow(2, 8 * i)) & 0xff);
    var ctPad = ct.slice();
    while (ctPad.length % 16 !== 0) ctPad.push(0);
    var S = ghash(H, ctPad.concat(lenBlock));
    var EJ0 = aesEncryptBlock(J0, expanded);
    for (var j = 0; j < 16; j++) if ((S[j] ^ EJ0[j]) !== tag[j]) throw new Error("GCM tag mismatch");
    var out = [], ctr = J0;
    for (var off = 0; off < ct.length; off += 16) {
        ctr = inc32(ctr);
        var ks = aesEncryptBlock(ctr, expanded);
        for (var b = 0; b < 16 && off + b < ct.length; b++) out.push(ct[off + b] ^ ks[b]);
    }
    return out;
}
function bytesToUtf8(bytes) {
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    try { return decodeURIComponent(escape(s)); } catch (e) { return s; }
}

function unpackPacked(html) {
    var m = html.match(/eval\(function\(p,a,c,k,e,d\)[\s\S]*?\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\)/);
    if (!m) return null;
    var payload = m[1], radix = parseInt(m[2], 10), count = parseInt(m[3], 10);
    var words = m[4].split("|");
    var digits = "0123456789abcdefghijklmnopqrstuvwxyz";
    function base(n) { if (n < radix) return n < 36 ? digits.charAt(n) : String.fromCharCode(n + 29); return base(Math.floor(n / radix)) + base(n % radix); }
    var sym = {};
    for (var i = 0; i < count; i++) { var tok = base(i); sym[tok] = (i < words.length && words[i]) ? words[i] : tok; }
    return payload.replace(/\b[0-9a-zA-Z]+\b/g, function (w) { return sym[w] || w; });
}

function scanEmbedHtml(html) {
    var m = html.match(/["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/);
    if (m) return m[1];
    var datas = html.match(/const\s+datas\s*=\s*["']([A-Za-z0-9+/=]{40,})["']/);
    if (datas) {
        var dec = b64ToString(datas[1]);
        var m2 = dec.match(/https?:\/\/[^\s"']+\.m3u8[^\s"']*/);
        if (m2) return m2[0];
    }
    var un = unpackPacked(html);
    if (un) {
        var lm = un.match(/var links=\{([^}]+)\}/);
        if (lm) {
            var h2 = lm[1].match(/"hls2":"([^"]+)"/);
            if (h2) return h2[1];
        }
        var m3 = un.match(/https?:\/\/[^\s"']+\.m3u8[^\s"']*/);
        if (m3) return m3[0];
    }
    var f = html.match(/["']file["']\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i);
    if (f) return f[1];
    return null;
}

function hostLabel(url) {
    var h = (url.match(/^https?:\/\/([^/]+)/) || [])[1] || "Server";
    if (h.indexOf("abyssplayer") !== -1) return "Abyss";
    if (h.indexOf("emturbovid") !== -1) return "TurboVid";
    if (h.indexOf("filemoon") !== -1) return "Filemoon";
    if (h.indexOf("upns") !== -1 || h.indexOf("strp2p") !== -1) return "P2P";
    return h.split(".")[0];
}

function mkStream(embedUrl, label, url, quality, subtitles) {
    var st = {
        name: "Nunadrama - " + hostLabel(embedUrl) + (quality && quality !== "Unknown" ? " " + quality : ""),
        title: label,
        url: url,
        quality: quality || "Unknown",
        size: "Unknown",
        headers: { "User-Agent": UA, "Referer": embedUrl },
        provider: "nunadrama"
    };
    if (subtitles && subtitles.length) st.subtitles = subtitles;
    return st;
}

// Filemoon (Byse): /api/videos/<code> -> playback terenkripsi AES-256-GCM.
// Kunci = gabungan key_parts terpilih: version "n" (1..20) memilih
// potongan ke-n dan ke-(31-n), masing-masing 16 byte -> kunci 32 byte.
function resolveFilemoon(embedUrl, label, titleNorm) {
    var origin = embedUrl.match(/^https?:\/\/[^/]+/)[0];
    var code = (embedUrl.match(/\/(?:e|d)\/([A-Za-z0-9]+)/) || [])[1];
    if (!code) return Promise.resolve([]);
    return withTimeout(fetch(origin + "/api/videos/" + code, {
        headers: { "User-Agent": UA, "Referer": embedUrl, "Accept": "application/json" }
    }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }))
    .then(function (j) {
        if (!j || !j.playback) return [];
        // Anti salah judul: judul API harus memuat judul TMDB.
        if (titleNorm && norm(j.title).indexOf(titleNorm) === -1) return [];
        var pb = j.playback;
        var parts = Array.isArray(pb.key_parts) ? pb.key_parts : [];
        var n = parseInt(String(pb.version || "").trim(), 10);
        if (n >= 1 && n <= 20) {
            var idx = [n, 31 - n];
            if (idx.every(function (i) { return i >= 1 && i <= parts.length; })) {
                parts = idx.map(function (i) { return parts[i - 1]; });
            }
        }
        var key = [];
        parts.forEach(function (p) { key = key.concat(b64urlToBytes(p)); });
        if ([16, 24, 32].indexOf(key.length) === -1) return [];
        var plain = bytesToUtf8(aesGcmDecrypt(key, b64urlToBytes(pb.iv), b64urlToBytes(pb.payload)));
        var cfg = JSON.parse(plain);
        var tracks = (cfg.tracks || []).map(function (t, i) {
            var lang = String(t.label || t.language || t.lang || "").toLowerCase();
            return { id: "nunadrama-track-" + i, url: t.url || t.file, lang: lang.indexOf("indo") !== -1 ? "id" : (lang.indexOf("eng") !== -1 ? "en" : lang.slice(0, 2)) };
        }).filter(function (t) { return t.url && (t.lang === "id" || t.lang === "en"); });
        return (cfg.sources || []).filter(function (s) { return s && s.url; }).map(function (s) {
            var q = s.label && /\d{3,4}p/.test(s.label) ? s.label.match(/\d{3,4}p/)[0] : (s.height ? s.height + "p" : "Unknown");
            return mkStream(embedUrl, label, s.url, q, tracks);
        });
    }).catch(function () { return []; });
}

function resolveP2p(embedUrl, referer, label) {
    var hash = (embedUrl.split("#")[1] || "").trim();
    if (!hash) return Promise.resolve([]);
    var origin = embedUrl.match(/^https?:\/\/[^/]+/)[0];
    return withTimeout(fetch(origin + "/api/public/resolve?file1=" + encodeURIComponent(hash), {
        headers: { "User-Agent": UA, "Referer": origin + "/" }
    }).then(function (r) { return r.json(); })).then(function (j) {
        if (!j || !j.url) return [];
        if (j.url.indexOf(".m3u8") !== -1) return [mkStream(embedUrl, label, j.url, "Unknown")];
        return fetchText(j.url, embedUrl).then(function (html) {
            var m3u8 = scanEmbedHtml(html);
            return m3u8 ? [mkStream(embedUrl, label, m3u8, "Unknown")] : [];
        }).catch(function () { return []; });
    }).catch(function () { return []; });
}

function resolveEmbed(embedUrl, referer, label, titleNorm) {
    if (/filemoon\.[a-z]+\/(e|d)\//.test(embedUrl)) return resolveFilemoon(embedUrl, label, titleNorm);
    if (embedUrl.indexOf("#") !== -1 && /upns|strp2p/.test(embedUrl)) return resolveP2p(embedUrl, referer, label);
    return fetchText(embedUrl, referer).then(function (html) {
        var m3u8 = scanEmbedHtml(html);
        return m3u8 ? [mkStream(embedUrl, label, m3u8, "Unknown")] : [];
    }).catch(function () { return []; });
}

function discoverBase() {
    return fetchText(GATEWAY + "/").then(function (html) {
        var m = html.match(/https?:\/\/s\d+\.nunadrama\.[a-z]+/);
        return m ? m[0] : FALLBACK_HOSTS[0];
    }).catch(function () { return FALLBACK_HOSTS[0]; });
}

function extractLinks(html, base) {
    var out = [], seen = {};
    var re = /href=["']([^"']+)["']/gi, m;
    while ((m = re.exec(html)) !== null) {
        var u = m[1].replace(/&#038;/g, "&");
        if (u.indexOf("/") === 0) u = base + u;
        if (u.indexOf(base) !== 0) continue;
        if (!/\/(eps|tv|movie)\//.test(u)) continue;
        u = u.split("?")[0];
        if (!seen[u]) { seen[u] = true; out.push(u); }
    }
    return out;
}

// Nomor episode dari slug: -eps-12-, -episode-12, -eps-12-end
function episodeOf(url) {
    var m = url.match(/-(?:eps|episode)-(\d+)(?:-|\/|$)/);
    return m ? parseInt(m[1], 10) : null;
}
function seasonOf(url) {
    var m = url.match(/-season-(\d+)-/);
    return m ? parseInt(m[1], 10) : null;
}

function getStreams(tmdbId, mediaType, seasonNum, episodeNum) {
    var kind = mediaType === "movie" ? "movie" : "tv";
    var season = seasonNum || 1, episode = episodeNum || 1;
    return withTimeout(fetch("https://api.themoviedb.org/3/" + kind + "/" + tmdbId + "?api_key=" + TMDB_API_KEY, { headers: { "User-Agent": UA } }).then(function (r) { return r.json(); }))
        .then(function (tm) {
            var title = tm.title || tm.name || "";
            var original = tm.original_title || tm.original_name || "";
            var year = (tm.release_date || tm.first_air_date || "").substring(0, 4);
            if (!title) return [];
            var titleNorm = norm(title);
            var label = title + (kind === "tv" ? " S" + season + "E" + episode : (year ? " (" + year + ")" : ""));
            var slugs = [];
            [title, original].forEach(function (t) { var s = slugify(t); if (s && slugs.indexOf(s) === -1) slugs.push(s); });

            return discoverBase().then(function (base) {
                function slugOf(url) { return url.replace(base, "").replace(/^\/(eps|tv|movie)\//, "").replace(/\/$/, ""); }
                function slugMatchesTitle(url) {
                    var s = slugOf(url);
                    return slugs.some(function (sl) { return s === sl || s.indexOf(sl + "-") === 0; });
                }
                function epMatches(url) {
                    if (episodeOf(url) !== episode) return false;
                    var so = seasonOf(url);
                    if (season > 1) return so === season;
                    return so === null || so === 1;
                }

                // Kandidat URL tontonan dari pencarian situs + tebakan slug.
                function candidateUrls() {
                    var guesses = [];
                    slugs.forEach(function (slug) {
                        if (kind === "movie") {
                            if (year) guesses.push(base + "/" + slug + "-" + year + "/");
                            guesses.push(base + "/tv/" + slug + "-sub-indo/");
                            guesses.push(base + "/tv/" + slug + "-subtitle-indonesia/");
                            guesses.push(base + "/" + slug + "/");
                        } else {
                            guesses.push(base + "/eps/" + slug + "-eps-" + episode + "-sub-indo/");
                            guesses.push(base + "/eps/" + slug + "-season-" + season + "-episode-" + episode + "/");
                            guesses.push(base + "/eps/" + slug + "-episode-" + episode + "/");
                            guesses.push(base + "/eps/" + slug + "-eps-" + episode + "-end-sub-indo/");
                        }
                    });
                    return fetchText(base + "/?s=" + encodeURIComponent(title), base + "/").then(function (html) {
                        var links = extractLinks(html, base).filter(slugMatchesTitle);
                        var direct = kind === "tv"
                            ? links.filter(function (u) { return u.indexOf("/eps/") !== -1 && epMatches(u); })
                            : links.filter(function (u) { return u.indexOf("/eps/") === -1; });
                        var series = links.filter(function (u) { return u.indexOf("/tv/") !== -1; });
                        var fromSeries = Promise.resolve([]);
                        if (kind === "tv" && series.length) {
                            fromSeries = fetchText(series[0], base + "/").then(function (shtml) {
                                return extractLinks(shtml, base).filter(function (u) {
                                    return u.indexOf("/eps/") !== -1 && slugMatchesTitle(u) && epMatches(u);
                                });
                            }).catch(function () { return []; });
                        }
                        return fromSeries.then(function (eps) {
                            var out = [], seen = {};
                            eps.concat(direct).concat(guesses).forEach(function (u) {
                                if (!seen[u]) { seen[u] = true; out.push(u); }
                            });
                            return out;
                        });
                    }).catch(function () { return guesses; });
                }

                function tryWatch(url) {
                    var variants = [url, url + "?player=2", url + "?player=3", url + "?player=4"];
                    return Promise.all(variants.map(function (v) {
                        return fetchText(v, base + "/").then(function (html) {
                            // Verifikasi judul halaman cocok dengan judul TMDB.
                            var pt = norm((html.match(/<title>([^<]+)/i) || [])[1] || "");
                            if (titleNorm && pt.indexOf(titleNorm) === -1) return null;
                            var ifr = html.match(/<iframe[^>]*src=["'](https?:\/\/[^"']+)["']/i);
                            return ifr ? ifr[1] : null;
                        }).catch(function () { return null; });
                    })).then(function (found) {
                        var embeds = [];
                        found.forEach(function (u) { if (u && embeds.indexOf(u) === -1) embeds.push(u); });
                        if (!embeds.length) return null;
                        return Promise.all(embeds.slice(0, 4).map(function (eu) {
                            return resolveEmbed(eu, url, label, titleNorm);
                        })).then(function (rs) {
                            var out = [], seen = {};
                            rs.forEach(function (arr) { arr.forEach(function (s) {
                                if (!seen[s.url]) { seen[s.url] = true; out.push(s); }
                            }); });
                            return out.length ? out : null;
                        });
                    });
                }

                return candidateUrls().then(function (urls) {
                    var chain = Promise.resolve(null);
                    urls.slice(0, 6).forEach(function (u) {
                        chain = chain.then(function (found) {
                            if (found && found.length) return found;
                            return tryWatch(u);
                        });
                    });
                    return chain.then(function (found) { return found || []; });
                });
            });
        })
        .then(function (streams) { return attachFirkaizen(streams, tmdbId, mediaType, seasonNum, episodeNum); })
        .catch(function (err) { console.error("[Nunadrama] Error:", err && err.message); return []; });
}

if (typeof module !== "undefined" && module.exports) { module.exports = { getStreams: getStreams }; }
else { global.NunadramaScraperModule = { getStreams: getStreams }; }

// ---- Subtitle lunak id+en dari API terbuka FirKaizen (berbasis TMDB id) ----
// Dipasang ke stream hasil provider ini; bahasa yang sudah ada tidak diduplikasi.
function firkaizenSubs(tmdbId, mediaType, seasonNum, episodeNum) {
    var langs = ["id", "en"];
    var jobs = langs.map(function (lang) {
        var u = "https://play.firkaizen.id/api/subtitles/file?tmdb_id=" + tmdbId +
            "&media_type=" + (mediaType === "tv" ? "tv" : "movie") + "&language=" + lang;
        if (mediaType === "tv") u += "&season=" + (seasonNum || 1) + "&episode=" + (episodeNum || 1);
        function attempt() {
            var ctrl = new AbortController();
            var timer = setTimeout(function () { ctrl.abort(); }, 6000);
            return fetch(u, { signal: ctrl.signal }).then(function (r) {
                clearTimeout(timer);
                if (!r.ok) return null;
                if (r.body && r.body.cancel) { try { r.body.cancel(); } catch (e) {} }
                return { id: "firkaizen-" + lang, url: u, lang: lang };
            }).catch(function () { clearTimeout(timer); return null; });
        }
        return attempt().then(function (hit) {
            if (hit) return hit;
            return new Promise(function (res) { setTimeout(res, 400); }).then(attempt);
        });
    });
    return Promise.all(jobs).then(function (arr) {
        return arr.filter(function (x) { return !!x; });
    });
}

function attachFirkaizen(streams, tmdbId, mediaType, seasonNum, episodeNum) {
    if (!streams || !streams.length) return Promise.resolve(streams);
    return firkaizenSubs(tmdbId, mediaType, seasonNum, episodeNum).then(function (subs) {
        if (subs.length) {
            streams.forEach(function (s) {
                var existing = s.subtitles || [];
                var have = {};
                existing.forEach(function (x) { have[x.lang] = true; });
                var add = subs.filter(function (x) { return !have[x.lang]; });
                if (add.length) s.subtitles = existing.concat(add);
            });
        }
        return streams;
    }).catch(function () { return streams; });
}
