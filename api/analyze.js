const CLASSES = ["conforme", "mancha", "furo", "costura_aberta"];
const IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

function sendJson(res, status, payload) {
  res.status(status).json(payload);
}

module.exports = async function analyze(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { error: "Method not allowed." });
  }

  const contentType = req.headers?.["content-type"]?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return sendJson(res, 415, { error: "Content-Type must be application/json." });
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return sendJson(res, 400, { error: "A JSON object is required." });
  }

  const { imageBase64, mimeType } = body;
  if (
    typeof imageBase64 !== "string" ||
    !imageBase64.trim() ||
    typeof mimeType !== "string" ||
    !IMAGE_MIME_TYPES.has(mimeType.toLowerCase())
  ) {
    return sendJson(res, 400, { error: "Provide a base64 image and a supported image mimeType." });
  }

  if (imageBase64.length > 5_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) {
    return sendJson(res, 400, { error: "The image payload is invalid or too large." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return sendJson(res, 500, { error: "Gemini API is not configured." });
  }

  const prompt = [
    "Esegui il controllo qualità visivo di un capo di maglieria.",
    "Classifica il capo esattamente in una di queste classi: conforme, mancha, furo, costura_aberta.",
    "conforme significa capo integro; mancha significa macchia; furo significa foro; costura_aberta significa cucitura aperta.",
    "Rispondi esclusivamente con un JSON valido: nessun markdown o testo aggiuntivo.",
    'Usa lo schema: {"classe":"conforme | mancha | furo | costura_aberta","confidenza":numero da 0 a 100,"descrizione":"breve descrizione tecnica del difetto rilevato o conferma che il capo è integro"}.',
    "La confidenza deve essere un numero percentuale da 0 a 100."
  ].join(" ");

  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: prompt },
              { inlineData: { mimeType: mimeType.toLowerCase(), data: imageBase64 } }
            ]
          }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                classe: { type: "STRING", enum: CLASSES },
                confidenza: { type: "NUMBER" },
                descrizione: { type: "STRING" }
              },
              required: ["classe", "confidenza", "descrizione"],
              propertyOrdering: ["classe", "confidenza", "descrizione"]
            }
          }
        })
      }
    );

    if (!response.ok) {
      const errorMessage = await response.text();
      console.error("Gemini API request failed", response.status, errorMessage);
      return sendJson(res, 502, {
        error: "Gemini could not analyze the image.",
        details: {
          status: response.status,
          message: errorMessage
        }
      });
    }

    const result = await response.json();
    const text = result.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("")
      .trim();
    if (!text) {
      return sendJson(res, 502, { error: "Gemini returned an empty analysis." });
    }

    let analysis;
    try {
      analysis = JSON.parse(text);
    } catch {
      return sendJson(res, 502, { error: "Gemini returned an invalid analysis." });
    }

    if (
      !analysis ||
      !CLASSES.includes(analysis.classe) ||
      typeof analysis.confidenza !== "number" ||
      !Number.isFinite(analysis.confidenza) ||
      analysis.confidenza < 0 ||
      analysis.confidenza > 100 ||
      typeof analysis.descrizione !== "string" ||
      !analysis.descrizione.trim()
    ) {
      return sendJson(res, 502, { error: "Gemini returned an analysis outside the required schema." });
    }

    return sendJson(res, 200, {
      classe: analysis.classe,
      confidenza: analysis.confidenza,
      descrizione: analysis.descrizione.trim()
    });
  } catch {
    return sendJson(res, 502, { error: "Unable to reach Gemini for image analysis." });
  }
};
