"""Inspect only the first public response, using the portfolio Worker health client."""
import json
from pathlib import Path
import sys
import urllib.error
import urllib.request


class InspectRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def inspect(url):
    site = json.loads(Path(__file__).with_name("cache-sites.json").read_text())["curriculum-vitae"]
    if url not in {"https://www.tsilva.eu" + path[:-1] for path in site["portfolio"]}:
        raise ValueError("Unregistered portfolio probe")
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": "production-delivery"})
    try:
        response = urllib.request.build_opener(InspectRedirect()).open(req, timeout=8)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        headers = response.headers
        if "cf-mitigated" in headers or "set-cookie" in headers:
            raise ValueError("Challenge or cookie on portfolio redirect")
        fields = {}
        for name in ("location", "x-portfolio-cache"):
            value, = headers.get_all(name, [])
            fields[name] = value
        return {"status": response.code, "headers": fields}


if __name__ == "__main__":
    print(json.dumps(inspect(sys.argv[1])))
