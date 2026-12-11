import { inferReportResearchKind } from "./report-research-intent.js";

const beijingDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", dateStyle: "short" });

export function buildSportsTurnInstruction(prompt: string, now = new Date()): string {
  if (inferReportResearchKind(prompt) !== "sports") return "";

  return [
    `Sports scoreboard calendar in Asia/Shanghai (UTC+08): today ${beijingDate.format(now)}, yesterday ${beijingDate.format(now.getTime() - 86400000)}.`,
    "For real scores and fixtures, identify the requested competition and date window first. Respect any time zone the user specifies. Sports scoreboard arguments date_from and date_to are Beijing calendar dates; an evening search may include the following morning where relevant. Only count events within the requested window.",
    "Verify fixtures before predicting scores or asking which match the user means. Use sports_score for supported leagues (fifa.world, nba, mlb, nhl), or an official fixture source if the tool is unavailable or does not cover the competition. For the FIFA World Cup without an age group or other qualifier, check the senior men's tournament first and state that scope.",
    "When the scoreboard verifies zero matches, make the first sentence a standalone fact with the competition, requested date and zero matches. Omit first-person narration about checking or searching. Put source attribution in a separate sentence. If asked for a prediction, follow the fact with a direct statement that there is no game to predict, and finish there. Only add other competitions or dates as separate, verified context when requested.",
    "For a finals series, give the edition, total games and aggregate series score together. Label individual game scores separately.",
  ].join("\n");
}
