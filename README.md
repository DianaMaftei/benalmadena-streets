# Streets I've Seen (Benalmádena)

A phone web app for highlighting the streets you have seen, with notes and photos.

- `docs/` is the whole website. Put it on any static host with HTTPS (GitHub Pages, Netlify).
- On the phone, open the site in Chrome, then menu > Add to Home screen.
- Without a share link, highlights, notes and photos stay on the device (**Share** saves or opens a backup file).
- With a secret link (`#edit=...` or `#view=...`) the map is shared through Supabase; `supabase/schema.sql`
  sets up the database. Never commit a link.

## Working on it

    python -m http.server 8765 --directory docs   # run locally
    node tools/test_streets.js                    # check the street snapping
    python tools/build_streets.py                 # refresh streets from OpenStreetMap

Map and street data © OpenStreetMap contributors (ODbL).
