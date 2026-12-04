# WhereLag

Find out where your internet is lagging.　[中文](README.md)

**Live site: <https://limerence0z3.github.io/WhereLag/>** (the interface is in Traditional Chinese)

Speedtest tells you how fast your connection is; WhereLag tells you **why it is slow and what to do about it**.
You pick what is bothering you (slow web pages, buffering video, game lag…), WhereLag measures your speed and the latency
to several popular sites, and explains in plain language where the problem most likely is — your device and Wi-Fi,
your home network, your ISP, or one particular website — and what to try next.

No sign-in, no cookies, and your IP address is never stored.

## Features

- **Test and diagnosis**: a Cloudflare speed test (download, upload, idle and loaded latency) plus latency to 7 popular sites.
  Based on the problem you picked, WhereLag gives a score, where the bottleneck is, the reasons, suggestions and how confident it is
- **Guided retests**: change one thing at a time (move closer to the router, plug in a cable, switch to mobile data…)
  and compare before and after
- **Continuous observation**: for intermittent problems, measure latency every second for 1, 3 or 10 minutes and mark
  latency spikes and dropouts; press "it just lagged" to mark the moment
- **Comparisons**: with users of the same ISP (public Cloudflare Radar data), with your own earlier results (kept in your browser),
  and a public statistics page
- **Share links**: send a whole round of tests to family or your ISP's support; links expire after 90 days

## Architecture

```text
Browser (GitHub Pages: plain HTML, CSS and JavaScript, no build step)
 ├─ Speed test: Cloudflare speedtest library → speed.cloudflare.com
 ├─ Site latency: the browser connects directly to Google, YouTube, Shopee, PTT…
 ├─ Diagnosis rules: computed in the browser (frontend/js/diagnosis.js)
 └─ API: Render (Python FastAPI, Singapore)
      ├─ DB-IP Lite: ISP and county from the IP address (offline lookup; the IP is discarded right after)
      ├─ Cloudflare Radar API: speed distribution and current status for the same ISP
      └─ Neon PostgreSQL (Singapore): anonymous results, kept 90 days, then only daily statistics
```

| Folder or file | Contents |
|---|---|
| `frontend/` | Web pages (see [frontend/README.md](frontend/README.md), in Chinese) |
| `backend/` | API (see [backend/README.md](backend/README.md), in Chinese) |
| `docs/` | Design documents (diagnosis rules, comparison rules, M0 feasibility study, AI development log), in Chinese |
| `spikes/m0/` | Feasibility test pages written before development |
| `render.yaml` | Render deployment settings |
| `.github/workflows/` | Automated tests and site publishing |

## Running locally

Requires Python 3.12+ and Node.js (only for the frontend tests).

```bash
# Backend (in the backend folder)
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python scripts/download_ipdb.py      # downloads the IP databases (about 135 MB)
.venv/bin/uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000 --no-access-log

# Web pages (in the WhereLag folder, in another terminal)
python3 -m http.server 8765 --bind 127.0.0.1
```

Open <http://127.0.0.1:8765/frontend/index.html>; the page connects to the local backend automatically.
The Cloudflare Radar comparison needs an API token in `backend/.env` (template: `backend/.env.example`); everything else works without it.

## Tests

```bash
cd frontend && node --test tests/*.test.js          # frontend
cd backend && .venv/bin/python -m pytest            # backend
```

They also run on every push (`.github/workflows/tests.yml`).

## Deployment

- **Web pages**: on every push to `main`, GitHub Actions runs the frontend tests and publishes `frontend/` to GitHub Pages
- **Backend**: created on Render from `render.yaml` (New → Blueprint) and redeployed on every push to `main`.
  The database URL (`DATABASE_URL`) and the Cloudflare token (`CLOUDFLARE_API_TOKEN`) are entered in the Render dashboard, never committed
- **Database**: Neon free plan; tables are created automatically on first start

The free backend sleeps after 15 minutes without traffic and takes about a minute to wake up. The page wakes it as soon as it opens,
so it is usually ready by the time the test finishes.

## Privacy

- Results are stored anonymously for statistics and comparisons; **IP addresses are never stored** (they are only used,
  at the moment a result arrives, to look up the ISP and county)
- Individual results are kept for 90 days, after which only daily statistics remain
- Speed test results are also sent to Cloudflare, and the sites used for latency checks can see your IP, as with normal browsing

See "隱私與資料來源" (Privacy and data sources) on the site for the full details.

## How it was built

A final project for an Internet Applications course. Development was assisted by Claude Code (Claude Opus 5.5) for coding,
review and testing; the main prompts and what the AI did are recorded in [docs/ai-log.md](docs/ai-log.md) (in Chinese).

## License

- WhereLag's code: [MIT](LICENSE)
- [Cloudflare speedtest](https://github.com/cloudflare/speedtest) (`frontend/vendor/`, unmodified): MIT
- [IP Geolocation by DB-IP](https://db-ip.com) (downloaded at deploy time, not in this repository): CC BY 4.0
- [Cloudflare Radar](https://radar.cloudflare.com) data: CC BY-NC 4.0
