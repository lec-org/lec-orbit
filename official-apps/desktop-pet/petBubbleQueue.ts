import { pickPetDialogue, type DesktopPetMessageEvent, type InstalledPetPackSummary, type PetFeedResponseDTO, type PetMood } from '../../src/shared/pet';

export interface PetBubbleItem extends DesktopPetMessageEvent {
  action?: PetFeedResponseDTO['reaction']['action'] | 'wave' | 'pet' | 'dizzy';
}

export function resolveFeedBubbleSpeech(pack: InstalledPetPackSummary, reaction: PetFeedResponseDTO['reaction']) {
  if (!pack.builtin) {
    if (reaction.leveledUp && pack.dialogues?.levelUp?.some(line => line.trim())) {
      return pickPetDialogue(pack, 'levelUp');
    }
    if (pack.dialogues?.feed?.[reaction.foodId]?.some(line => line.trim())) {
      return pickPetDialogue(pack, 'feed', reaction.foodId);
    }
  }
  return reaction.speech.trim() || pickPetDialogue(pack, reaction.leveledUp ? 'levelUp' : 'feed', reaction.foodId);
}

export function resolveMoodForLevel(level: PetBubbleItem['level']): PetMood {
  if (level === 'warning' || level === 'error') return 'alert';
  return level === 'success' ? 'happy' : 'talking';
}

export function enqueuePetBubble(queue: PetBubbleItem[], item: PetBubbleItem, maxSize = 20) {
  return maxSize > 0 ? [...queue, item].slice(-maxSize) : [];
}

export function computeBubbleDurationMs(text: string) {
  return Math.min(15000, 4500 + Array.from(text).length * 70);
}
