# Streets I've Seen (Benalmádena)

A phone web app for highlighting the streets you have seen, with notes and photos.

- `docs/` is the whole website. Put it on any static host with HTTPS (GitHub Pages, Netlify).
- On the phone, open the site in Chrome, then menu > Add to Home screen.
- Highlights, notes and photos are stored only on the device. Use **Backup** to save or open a copy.

## Working on it

    python -m http.server 8765 --directory docs   # run locally
    node tools/test_streets.js                    # check the street snapping
    python tools/build_streets.py                 # refresh streets from OpenStreetMap

Map and street data © OpenStreetMap contributors (ODbL).
