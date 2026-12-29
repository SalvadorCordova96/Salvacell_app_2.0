export type VoiceDevice = Record<string, string>;
export type VoicePreview = {
  summary: string;
  uncertainties: string[];
  customer: Record<string, string>;
  devices: VoiceDevice[];
  lookup: { type: 'lookup_customer_candidates'; name?: string; phone?: string } | null;
};
