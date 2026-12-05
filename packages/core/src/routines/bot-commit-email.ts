/**
 * The commit author a bot's repairs use, so its commits can be told from people's. The `.invalid`
 * domain never receives mail.
 */
export function botCommitEmail(botId: string): string {
  return `bot-${botId}@users.noreply.invalid`;
}
