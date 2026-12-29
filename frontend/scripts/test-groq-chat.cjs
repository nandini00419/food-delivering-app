const API_KEY = process.env.GROQ_API_KEY?.trim();
const MODEL = process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-20b";

async function testGroqChat() {
  if (!API_KEY) {
    throw new Error("GROQ_API_KEY is missing. Set it in the project-root .env file.");
  }

  console.log(`Testing model: ${MODEL}\n`);

  const response = await fetch(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          {
            role: "user",
            content:
              "Recommend three popular vegetarian Indian dishes for a food ordering application.",
          },
        ],
        max_completion_tokens: 300,
      }),
    }
  );

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Groq returned an unreadable response (${response.status}).`);
  }

  if (!response.ok) {
    const apiMessage =
      result &&
      typeof result === "object" &&
      result.error &&
      typeof result.error.message === "string"
        ? result.error.message
        : response.statusText;
    throw new Error(`Groq API error (${response.status}): ${apiMessage}`);
  }

  const choice = result?.choices?.[0];
  if (!choice || typeof choice.message?.content !== "string") {
    throw new Error("Groq returned no text response.");
  }

  console.log("MODEL:", result.model);
  console.log("\nAI RESPONSE:\n");
  console.log(choice.message.content);

  console.log("\nUSAGE:");
  console.log(JSON.stringify(result.usage ?? {}, null, 2));
}

testGroqChat().catch((error) => {
  console.error("TEST FAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
