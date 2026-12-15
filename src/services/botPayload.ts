import { DesktopPetMessageSchema } from '@shared/pet';

export function parseBotPayload(payload?: Record<string, unknown> | null) {
  const { level, mood, url, bubbleText } = DesktopPetMessageSchema.shape;
  return {
    silent: payload?.silent === true,
    botName: typeof payload?.botName === 'string' ? payload.botName.trim().slice(0, 32) : '',
    level: level.safeParse(payload?.level).data ?? 'info',
    mood: mood.safeParse(payload?.mood).data,
    url: url.safeParse(payload?.url).data,
    bubbleText: bubbleText.safeParse(payload?.bubbleText).data,
  };
}
