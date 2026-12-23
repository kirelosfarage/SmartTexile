const CLASSES = ["conforme", "mancha", "furo", "costura_aberta"];
const IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

function sendJson(res, status, payload) {
  res.status(status).json(payload);
}

const API_ERRORS = {
  en: {
    method: "Method not allowed.",
    contentType: "Content-Type must be application/json.",
    body: "A JSON object is required.",
    image: "Provide a base64 image and a supported image mimeType.",
    imageSize: "The image payload is invalid or too large.",
    language: "Language must be en or pt-PT.",
    apiKey: "Gemini API is not configured.",
    analyze: "Gemini could not analyze the image.",
    empty: "Gemini returned an empty analysis.",
    invalid: "Gemini returned an invalid analysis.",
    schema: "Gemini returned an analysis outside the required schema.",
    network: "Unable to reach Gemini for image analysis."
  },
  "pt-PT": {
    method: "Método não permitido.",
    contentType: "O tipo de conteúdo tem de ser application/json.",
    body: "É necessário um objeto JSON.",
    image: "Indique uma imagem em base64 e um mimeType de imagem suportado.",
    imageSize: "O conteúdo da imagem é inválido ou demasiado grande.",
    language: "O idioma tem de ser en ou pt-PT.",
    apiKey: "A API do Gemini não está configurada.",
    analyze: "Não foi possível analisar a imagem com o Gemini.",
    empty: "O Gemini devolveu uma análise vazia.",
    invalid: "O Gemini devolveu uma análise inválida.",
    schema: "O Gemini devolveu uma análise fora do esquema exigido.",
    network: "Não foi possível contactar o Gemini para analisar a imagem."
  }
};

module.exports = async function analyze(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { error: API_ERRORS.en.method });
  }

  const contentType = req.headers?.["content-type"]?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return sendJson(res, 415, { error: API_ERRORS.en.contentType });
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return sendJson(res, 400, { error: API_ERRORS.en.body });
  }

  const { imageBase64, mimeType } = body;
  const language = body.language === undefined ? "en" : body.language;
  if (language !== "en" && language !== "pt-PT") {
    return sendJson(res, 400, { error: API_ERRORS.en.language });
  }
  const errors = API_ERRORS[language];
  if (
    typeof imageBase64 !== "string" ||
    !imageBase64.trim() ||
    typeof mimeType !== "string" ||
    !IMAGE_MIME_TYPES.has(mimeType.toLowerCase())
  ) {
    return sendJson(res, 400, { error: errors.image });
  }

  if (imageBase64.length > 5_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) {
    return sendJson(res, 400, { error: errors.imageSize });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return sendJson(res, 500, { error: errors.apiKey });
  }

  const prompt = language === "pt-PT"
    ? [
      "Realiza o controlo de qualidade visual de uma peça de malha.",
      "Classifica a peça exatamente numa destas quatro classes: conforme, mancha, furo, costura_aberta.",
      "conforme significa peça intacta; mancha significa nódoa; furo significa buraco; costura_aberta significa costura aberta.",
      "Escreve o campo descrizione exclusivamente em português europeu (Português de Portugal), sem expressões do português do Brasil, inglês ou italiano.",
      "Responde exclusivamente com um objeto JSON válido, sem Markdown nem texto adicional.",
      'Utiliza este esquema: {"classe":"conforme | mancha | furo | costura_aberta","confidenza":número de 0 a 100,"descrizione":"descrição técnica breve do defeito detetado ou confirmação de que a peça está intacta"}.',
      "A confiança deve ser um valor numérico percentual entre 0 e 100."
    ].join(" ")
    : [
      "Perform a visual quality inspection of this knitted garment.",
      "Classify it as exactly one of these four classes: conforme, mancha, furo, costura_aberta.",
      "conforme means intact garment; mancha means stain; furo means hole; costura_aberta means open seam.",
      "Write the descrizione field exclusively in English. Do not use Portuguese, Brazilian Portuguese, or Italian.",
      "Respond only with a valid JSON object, with no Markdown or additional text.",
      'Use this schema: {"classe":"conforme | mancha | furo | costura_aberta","confidenza":number from 0 to 100,"descrizione":"brief technical description of the detected defect or confirmation that the garment is intact"}.',
      "Confidence must be a numeric percentage from 0 to 100."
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
        error: errors.analyze,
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
      return sendJson(res, 502, { error: errors.empty });
    }

    let analysis;
    try {
      analysis = JSON.parse(text);
    } catch {
      return sendJson(res, 502, { error: errors.invalid });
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
      return sendJson(res, 502, { error: errors.schema });
    }

    return sendJson(res, 200, {
      classe: analysis.classe,
      confidenza: analysis.confidenza,
      descrizione: analysis.descrizione.trim()
    });
  } catch {
    return sendJson(res, 502, { error: errors.network });
  }
};
