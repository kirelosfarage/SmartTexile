# SmartTextile QC

Factory-floor knitwear inspection demo using Gemini Vision, QR garment references, operator review, KPI tracking, and CSV export.

## Run locally

1. Set `GEMINI_API_KEY` in your Vercel project environment settings. For local development, store it in the ignored `.env.local` file.
2. Run the project with the Vercel CLI (`vercel dev`) so the `/api/analyze` serverless function is available.
3. Open the local URL printed by Vercel. Upload a JPG, PNG, WebP, or GIF, or capture a webcam frame.

The Gemini key is read only by `api/analyze.js` on the server and is never included in the frontend. The default automatic decision threshold is 85%; lower-confidence results require operator validation. Analysis uses `gemini-3.5-flash-lite`.

The interface supports English and European Portuguese (PT-PT). The selected language is sent with each analysis request and controls the language of Gemini's technical description.

Run the serverless handler tests with `node --test`.