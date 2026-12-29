const API_KEY = process.env.GROQ_API_KEY?.trim();
const MODEL = process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-20b";

async function testGroqToolCalling() {
  if (!API_KEY) {
    throw new Error("GROQ_API_KEY is missing. Set it in the project-root .env file.");
  }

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
            content: "Search for restaurants in Bengaluru.",
          },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "search_restaurants",
              description: "Search the food catalog for restaurants.",
              parameters: {
                type: "object",
                properties: {
                  city: { type: "string" },
                  query: { type: "string" },
                },
                required: ["city"],
                additionalProperties: false,
              },
            },
          },
        ],
        tool_choice: {
          type: "function",
          function: { name: "search_restaurants" },
        },
        max_completion_tokens: 128,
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
    throw new Error(`Groq tool-calling request failed (${response.status} ${response.statusText}).`);
  }

  const toolCall = result?.choices?.[0]?.message?.tool_calls?.[0];
  if (toolCall?.function?.name !== "search_restaurants") {
    throw new Error("The configured model did not return the requested tool call.");
  }

  let args;
  try {
    args = JSON.parse(toolCall.function.arguments);
  } catch {
    throw new Error("The model returned invalid JSON for the tool arguments.");
  }
  if (!args || typeof args !== "object" || args.city !== "Bengaluru") {
    throw new Error("The tool call did not contain the expected city argument.");
  }

  console.log("MODEL:", result.model);
  console.log("TOOL:", toolCall.function.name);
  console.log("ARGUMENTS:", JSON.stringify(args));
  console.log("Groq returned a valid function call.");
}

testGroqToolCalling().catch((error) => {
  console.error("TOOL-CALL TEST FAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
