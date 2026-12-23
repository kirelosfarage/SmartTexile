const assert = require("node:assert/strict");
const test = require("node:test");
const analyze = require("../api/analyze");

function createResponse() {
  return {
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    }
  };
}

function createRequest(overrides = {}) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: { imageBase64: "aGVsbG8=", mimeType: "image/jpeg" },
    ...overrides
  };
}

test("rejects non-POST requests", async () => {
  const res = createResponse();
  await analyze(createRequest({ method: "GET" }), res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.Allow, "POST");
});

test("requires a configured API key", async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  const res = createResponse();
  try {
    await analyze(createRequest(), res);
    assert.equal(res.statusCode, 500);
    assert.equal(res.payload.error, "Gemini API is not configured.");
  } finally {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  }
});

test("sends the image to Gemini and returns the validated result", async t => {
  const previousKey = process.env.GEMINI_API_KEY;
  const previousFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key";
  global.fetch = async (url, options) => {
    assert.match(url, /models\/gemini-3\.5-flash-lite:generateContent$/);
    assert.equal(options.headers["x-goog-api-key"], "test-key");
    const requestBody = JSON.parse(options.body);
    assert.equal(requestBody.generationConfig.responseMimeType, "application/json");
    assert.equal(requestBody.contents[0].parts[1].inlineData.data, "aGVsbG8=");
    assert.equal(requestBody.contents[0].parts[1].inlineData.mimeType, "image/jpeg");
    assert.match(requestBody.contents[0].parts[0].text, /exclusively in English/);
    assert.deepEqual(requestBody.generationConfig.responseSchema.properties.classe.enum, [
      "conforme",
      "mancha",
      "furo",
      "costura_aberta"
    ]);
    return {
      ok: true,
      async json() {
        return {
          candidates: [{
            content: {
              parts: [{ text: '{"classe":"mancha","confidenza":91,"descrizione":"Dark stain on the front panel."}' }]
            }
          }]
        };
      }
    };
  };
  t.after(() => {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });

  const res = createResponse();
  await analyze(createRequest(), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.payload, {
    classe: "mancha",
    confidenza: 91,
    descrizione: "Dark stain on the front panel."
  });
});

test("asks Gemini for a European Portuguese description when pt-PT is selected", async t => {
  const previousKey = process.env.GEMINI_API_KEY;
  const previousFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key";
  global.fetch = async (_url, options) => {
    const requestBody = JSON.parse(options.body);
    const prompt = requestBody.contents[0].parts[0].text;
    assert.match(prompt, /exclusivamente em português europeu \(Português de Portugal\)/);
    assert.match(prompt, /sem expressões do português do Brasil, inglês ou italiano/);
    return {
      ok: true,
      async json() {
        return {
          candidates: [{
            content: {
              parts: [{ text: '{"classe":"conforme","confidenza":95,"descrizione":"A peça está intacta."}' }]
            }
          }]
        };
      }
    };
  };
  t.after(() => {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });

  const res = createResponse();
  await analyze(createRequest({
    body: { imageBase64: "aGVsbG8=", mimeType: "image/jpeg", language: "pt-PT" }
  }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.descrizione, "A peça está intacta.");
});

test("rejects unsupported interface languages", async () => {
  const res = createResponse();
  await analyze(createRequest({
    body: { imageBase64: "aGVsbG8=", mimeType: "image/jpeg", language: "it" }
  }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.payload.error, "Language must be en or pt-PT.");
});

test("logs and returns the HTTP status and exact Gemini error body", async t => {
  const previousKey = process.env.GEMINI_API_KEY;
  const previousFetch = global.fetch;
  const previousConsoleError = console.error;
  const loggedErrors = [];
  const googleError = '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}';
  process.env.GEMINI_API_KEY = "test-key";
  global.fetch = async () => ({
    ok: false,
    status: 400,
    async text() {
      return googleError;
    }
  });
  console.error = (...args) => loggedErrors.push(args);
  t.after(() => {
    global.fetch = previousFetch;
    console.error = previousConsoleError;
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });

  const res = createResponse();
  await analyze(createRequest(), res);

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.payload, {
    error: "Gemini could not analyze the image.",
    details: {
      status: 400,
      message: googleError
    }
  });
  assert.deepEqual(loggedErrors, [["Gemini API request failed", 400, googleError]]);
});

test("localizes the analysis error for pt-PT while keeping provider diagnostics intact", async t => {
  const previousKey = process.env.GEMINI_API_KEY;
  const previousFetch = global.fetch;
  const previousConsoleError = console.error;
  process.env.GEMINI_API_KEY = "test-key";
  global.fetch = async () => ({
    ok: false,
    status: 404,
    async text() {
      return '{"error":{"code":404,"message":"Model not found."}}';
    }
  });
  console.error = () => {};
  t.after(() => {
    global.fetch = previousFetch;
    console.error = previousConsoleError;
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });

  const res = createResponse();
  await analyze(createRequest({
    body: { imageBase64: "aGVsbG8=", mimeType: "image/jpeg", language: "pt-PT" }
  }), res);
  assert.equal(res.statusCode, 502);
  assert.equal(res.payload.error, "Não foi possível analisar a imagem com o Gemini.");
  assert.equal(res.payload.details.status, 404);
  assert.equal(res.payload.details.message, '{"error":{"code":404,"message":"Model not found."}}');
});

test("rejects unsupported image types before calling Gemini", async () => {
  const res = createResponse();
  await analyze(createRequest({ body: { imageBase64: "aGVsbG8=", mimeType: "text/plain" } }), res);
  assert.equal(res.statusCode, 400);
});

test("rejects model responses outside the required schema", async t => {
  const previousKey = process.env.GEMINI_API_KEY;
  const previousFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key";
  global.fetch = async () => ({
    ok: true,
    async json() {
      return { candidates: [{ content: { parts: [{ text: '{"classe":"unknown","confidenza":100,"descrizione":"?"}' }] } }] };
    }
  });
  t.after(() => {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });

  const res = createResponse();
  await analyze(createRequest(), res);
  assert.equal(res.statusCode, 502);
  assert.equal(res.payload.error, "Gemini returned an analysis outside the required schema.");
});
