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
              parts: [{ text: '{"classe":"mancha","confidenza":91,"descrizione":"Macchia localizzata sul pannello."}' }]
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
    descrizione: "Macchia localizzata sul pannello."
  });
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
