import type { IBall, IMatch } from "./models.js";

function matchFacts(match: IMatch, balls: IBall[]): string[] {
  const batters = new Map<string, number>();
  for (const ball of balls) {
    if (ball.batter) batters.set(ball.batter, (batters.get(ball.batter) ?? 0) + ball.runs);
  }
  const leading = [...batters.entries()].sort((a, b) => b[1] - a[1])[0];
  const last = balls.at(-1);
  return [
    `Match: ${match.battingTeam} vs ${match.battingTeam === match.homeTeam ? match.awayTeam : match.homeTeam}.`,
    `Score: ${match.runs}/${match.wickets} after ${Math.floor(match.legalBalls / 6)}.${match.legalBalls % 6} overs.`,
    `Innings: ${match.innings}.`,
    ...(leading ? [`Top run-scorer in recorded ball data: ${leading[0]} (${leading[1]} runs).`] : ["No batter has scored in the recorded ball data yet."]),
    ...(last ? [`Last recorded ball #${last.seq}: ${last.batter} scored ${last.runs} batter runs; delivery total ${last.total}${last.wicket ? ", wicket" : ""}.`] : ["No deliveries have been recorded yet."])
  ];
}

export function fallbackCommentary(
  ball: Pick<IBall, "batter" | "bowler" | "runs" | "total" | "extrasType" | "wicket">,
  score: Pick<IMatch, "battingTeam" | "runs" | "wickets">
): string {
  if (ball.wicket) return `WICKET! ${ball.batter} is out. ${score.battingTeam} ${score.runs}/${score.wickets}.`;
  if (ball.total === 6) return `SIX! ${ball.batter} launches it over the rope. ${score.battingTeam} move to ${score.runs}/${score.wickets}.`;
  if (ball.total === 4) return `FOUR! ${ball.batter} finds the boundary. ${score.battingTeam} are ${score.runs}/${score.wickets}.`;
  if (ball.total === 0) return `Dot ball from ${ball.bowler}. ${score.battingTeam} ${score.runs}/${score.wickets}.`;
  return `${ball.batter} adds ${ball.total}${ball.extrasType ? ` (${ball.extrasType})` : ""}. ${score.battingTeam} ${score.runs}/${score.wickets}.`;
}

async function askModel(system: string, prompt: string): Promise<string | null> {
  const baseUrl = process.env.AI_BASE_URL;
  const apiKey = process.env.AI_API_KEY;
  const model = process.env.AI_MODEL;
  if (!baseUrl || !apiKey || !model) return null;
  const response = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 120,
      messages: [
        { role: "system", content: system },
        { role: "user", content: prompt }
      ]
    }),
    signal: AbortSignal.timeout(6000)
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`AI provider returned ${response.status}: ${body.slice(0, 180)}`);
  }
  const data: unknown = await response.json();
  if (typeof data !== "object" || data === null || !("choices" in data)) {
    throw new Error("AI provider returned an invalid response.");
  }
  const choices = data.choices;
  if (!Array.isArray(choices)) throw new Error("AI provider returned no choices.");
  const content = choices[0]?.message?.content;
  return typeof content === "string" ? content.trim().slice(0, 280) : null;
}

export async function generateCommentary(ball: IBall, match: IMatch): Promise<string> {
  const fallback = fallbackCommentary(ball, match);
  try {
    return (await askModel(
      "You are a concise cricket commentator. Use only the supplied delivery facts. Never invent statistics, events, or player details. One sentence, under 24 words.",
      `Delivery: batter=${ball.batter}, bowler=${ball.bowler}, batterRuns=${ball.runs}, extras=${ball.extras}, total=${ball.total}, wicket=${ball.wicket}. Score=${match.runs}/${match.wickets}.`
    )) || fallback;
  } catch (error) {
    console.error("AI commentary failed; using verified score-based commentary:", error);
    return fallback;
  }
}

export async function answerMatchQuestion(question: string, match: IMatch, balls: IBall[]): Promise<string> {
  const facts = matchFacts(match, balls);
  const normalized = question.toLowerCase();
  if (/top scorer|most runs|highest scorer|who.*scor/.test(normalized)) {
    return facts.find((fact) => fact.startsWith("Top run-scorer")) ?? "There are no recorded batting runs to rank yet.";
  }
  if (/score|how many runs|wickets|overs|current/.test(normalized)) {
    return facts[1] ?? "There is no recorded score yet.";
  }
  if (/last ball|last delivery|what happened/.test(normalized)) {
    return facts.at(-1) ?? "There are no recorded deliveries yet.";
  }
  const generated = await askModel(
    `Answer only with facts directly present in the supplied match data. If the data does not contain the answer, say so plainly. Do not infer or invent any player, score, or event. Match data:\n${facts.join("\n")}`,
    question
  );
  return generated ?? "I can't verify that from the match data recorded so far. Try asking about the score, top scorer, or last ball.";
}

const abusivePatterns = [
  /\b(?:kill yourself|kys|rape|slur)\b/i,
  /\b(?:fuck|shit|bitch|asshole|bastard)\b/i,
  /\b(?:idiot|moron|retard)\b/i
];

export function moderateChat(text: string): { allowed: boolean; reason?: string } {
  const normalized = text.replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
  if (!normalized || normalized.length > 280) {
    return { allowed: false, reason: "Messages must contain 1–280 characters." };
  }
  if (abusivePatterns.some((pattern) => pattern.test(normalized))) {
    return { allowed: false, reason: "Keep it respectful—this message was blocked by chat moderation." };
  }
  return { allowed: true };
}

export async function moderateChatWithAI(text: string): Promise<{ allowed: boolean; reason?: string }> {
  const rules = moderateChat(text);
  if (!rules.allowed) return rules;
  if (!process.env.AI_API_KEY || !process.env.AI_BASE_URL || !process.env.AI_MODEL) return rules;
  try {
    const verdict = await askModel(
      "You are a cricket fan-chat safety moderator. Block harassment, hateful slurs, threats, sexual abuse, and targeted abuse. Allow ordinary sports rivalry and criticism. Reply with exactly ALLOW or BLOCK.",
      text
    );
    if (verdict?.toUpperCase() === "BLOCK") {
      return { allowed: false, reason: "Keep it respectful—this message was blocked by AI chat moderation." };
    }
    if (verdict?.toUpperCase() !== "ALLOW") {
      throw new Error("AI moderator did not return ALLOW or BLOCK.");
    }
    return rules;
  } catch (error) {
    console.error("AI moderation was unavailable; local abuse filters remain active:", error);
    return rules;
  }
}
