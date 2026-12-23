// 会社別の指定がない時の時刻と、接続先・案内の既定値。日付は日本時間。
export const schedule = Object.freeze({
  jstOffsetMs: 9 * 3600000,
  digestMinute: 8 * 60 + 30,
  urgentFrom: 8 * 60, urgentTo: 21 * 60 + 30,
  handoff: '18:00', event: '10:00',
  midnight: '00:00', nextMidnight: '24:00', dayEnd: '23:59',
});
export const dayEndParts = Object.freeze(schedule.dayEnd.split(':').map(Number));
export const links = Object.freeze({
  embedding: 'http://127.0.0.1:11434',
  launcher: 'http://127.0.0.1',
  localOrigin: 'http://localhost',
  mailHelp: 'https://support.google.com/accounts/answer/185833',
  slackHelp: 'https://api.slack.com/messaging/webhooks',
  webhookPrefix: 'https://hooks.slack.com/services/',
});

// 質問への回答を接続前に渡せなかった場合と、通信制限を受けた場合の合計。
export const answerRetry = Object.freeze({ attempts: 3, waitMs: 60_000 });
