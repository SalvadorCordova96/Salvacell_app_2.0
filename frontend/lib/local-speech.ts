export type LocalSpeechResult = { isFinal: boolean; 0: { transcript: string } };
export type LocalSpeechRecognition = {
  processLocally: boolean;
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<LocalSpeechResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type LocalSpeechConstructor = {
  new(): LocalSpeechRecognition;
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>;
};
export type SpeechWindow = Window & { SpeechRecognition?: LocalSpeechConstructor; webkitSpeechRecognition?: LocalSpeechConstructor };

export async function createLocalSpeech(api: Pick<SpeechWindow, 'SpeechRecognition' | 'webkitSpeechRecognition'>): Promise<LocalSpeechRecognition | null> {
  for (const Constructor of [api.SpeechRecognition, api.webkitSpeechRecognition]) {
    if (!Constructor || typeof Constructor.available !== 'function') continue;
    for (const lang of ['es-MX', 'es-ES']) {
      try {
        if (await Constructor.available({ langs: [lang], processLocally: true }) !== 'available') continue;
        const recognition = new Constructor();
        // An unknown WebIDL property can be silently added as an expando; require
        // the actual browser capability before requesting access to the microphone.
        if (!('processLocally' in recognition)) continue;
        recognition.processLocally = true;
        if (recognition.processLocally !== true) continue;
        recognition.lang = lang;
        recognition.continuous = true;
        recognition.interimResults = true;
        return recognition;
      } catch { /* Try another local language or constructor; never fall back remotely. */ }
    }
  }
  return null;
}
