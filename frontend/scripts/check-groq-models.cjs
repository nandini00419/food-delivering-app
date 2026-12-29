const API_KEY = process.env.GROQ_API_KEY?.trim();
const MODEL = process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-20b";

async function checkGroqModels() {
  if (!API_KEY) {
    throw new Error("GROQ_API_KEY is missing. Set it in the project-root .env file.");
  }

  const response = await fetch("https://api.groq.com/openai/v1/models", {
    headers: {
      Authorization: `Bearer ${API_KEY}`,
    },
  });

  if (!response.ok) {
    throw new Error(
      `Groq model-list request failed (${response.status} ${response.statusText}).`
    );
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("Groq returned an unreadable model-list response.");
  }

  if (!Array.isArray(result?.data)) {
    throw new Error("Groq's response did not contain a model list.");
  }

  console.log("AVAILABLE GROQ MODELS");
  console.log("======================");
  result.data.forEach((model, index) => {
    if (typeof model?.id === "string") {
      console.log(`${index + 1}. ${model.id}`);
    }
  });

  const modelAvailable = result.data.some((model) => model?.id === MODEL);
  console.log(`\nConfigured model: ${MODEL}`);
  console.log(`Listed by Groq: ${modelAvailable ? "yes" : "no"}`);
  console.log("Total models:", result.data.length);

  if (!modelAvailable) {
    throw new Error(
      `Configured model "${MODEL}" was not returned by the Groq model-list endpoint.`
    );
  }
}

checkGroqModels().catch((error) => {
  console.error("MODEL CHECK FAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
