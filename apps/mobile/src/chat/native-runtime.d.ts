// Hermes が提供する global のうち、whisper.rn が利用するプロパティ。
declare const global: typeof globalThis & {
  Buffer?:unknown;
  whisperInitContext?:unknown;
};
