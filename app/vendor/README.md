# Vendored libraries
Served from erideid.com so the app doesn't depend on an outside file server (some phones, networks and content blockers block public CDNs).

| File | Package | License |
|---|---|---|
| `supabase-2.120.0.js` | @supabase/supabase-js 2.120.0 (UMD build) | MIT |
| `qrcode-generator-1.4.4.js` | qrcode-generator 1.4.4 | MIT |
| `jsqr-1.4.0.js` | jsqr 1.4.0 | Apache-2.0 |

To update one, replace the file with the package's same build and change the filename and the `<script>`/URL references in `app/index.html` and `app/app.js`.
