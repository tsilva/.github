"""Compare pre-migration public pages from the hosted release network."""
import re
from html.parser import HTMLParser

import sitefactory as sf


ORIGINAL = {
    "launch/index.html": (35482, "cce4c458199f217a04fae428e200a904736ae517120bb8cb0ddef43c9183444d"),
    "proposal/baseline.html": (111355, "7e2c387ab054229ec8ba58fa66c1dc8facee21584a4bb9fbb0e79d81f9205fec"),
    "proposal/checkout.html": (16714, "019b8b7d42d335b0c8d5fc4052919a503873c909e3fa07185231df9fb2c8193c"),
    "proposal/guest.html": (29765, "c0d073afd93658ea51b334f0140668b54816fa41f1ac913c6d1960dd0f27881b"),
    "proposal/index.html": (91884, "e1326ae1a9660505125c6fb033458aa8ff37b88c8d627e5f75cc3b219ffd5285"),
    "proposal/try.html": (194, "6938893ff0e0d970d89aa427fa7843d37865cae90743f1af1705000d6c10563a"),
}

class BeaconShape(HTMLParser):
    def handle_starttag(self, tag, attrs):
        known = ("defer", "async", "integrity", "crossorigin", "data-cf-beacon", "src",
                 "data-cfasync", "type", "referrerpolicy", "nonce")
        print("SiteFactory probe shape", [(k if k in known else "other", len(v or "")) for k, v in attrs],
              "src format", bool(re.fullmatch(r"https://static\.cloudflareinsights\.com/beacon\.min\.js(?:/v[a-zA-Z0-9]+)?",
                                               dict(attrs).get("src", ""))), flush=True)


def diagnose(data, expected):
    for tag in re.finditer(rb"<script\b[^>]*></script>", data):
        if b"static.cloudflareinsights.com" not in tag[0]:
            continue
        BeaconShape().feed(tag[0].decode())
        print("SiteFactory probe tag", len(tag[0]), "offset from end", len(data) - tag.end(),
              "before body", data[tag.end():].lstrip().startswith(b"</body>"),
              "strict match", bool(sf.BEACON.search(data)),
              "exact after removal", [(a, b) for a in range(3) for b in range(3)
                                      if tag.start() >= a and tag.end() + b <= len(data)
                                      and sf.digest(data[:tag.start()-a] + data[tag.end()+b:]) == expected], flush=True)


failed = False
for host, kind in sf.HOSTS.items():
    for route, key in sf.live_pages(kind).items():
        size, expected = ORIGINAL[kind + "/" + key]
        headers, data = sf.get("https://" + host + route, {}, 512 * 1024)
        match = sf.body_match(data, expected)
        policy = sf.page_policy(headers)
        print("SiteFactory probe", host, route, "policy", policy, "content", match,
              "bytes added", len(data) - size, "beacons", data.count(b"static.cloudflareinsights.com"),
              "edge references", data.count(b"/cdn-cgi/"), flush=True)
        if not (match and policy):
            diagnose(data, expected)
            failed = True
if failed:
    raise SystemExit("Unexplained SiteFactory response")
