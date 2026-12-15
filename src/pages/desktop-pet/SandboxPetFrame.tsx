import { useImperativeHandle, useRef, type Ref } from 'react';
import type { DesktopPetSandboxFrame } from '@shared/pet';
import styles from './DesktopPet.module.css';

export type SendPetFrame = (frame: DesktopPetSandboxFrame) => void;

export function SandboxPetFrame({ src, name, ref }: { src: string; name: string; ref: Ref<SendPetFrame> }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  // Opaque sandbox origins require '*'. Only send the public animation state.
  useImperativeHandle(ref, () => frame => iframe.current?.contentWindow?.postMessage(frame, '*'), []);
  return <iframe ref={iframe} sandbox="allow-scripts" src={src} title={name}
    tabIndex={-1} className={styles.sandboxFrame} />;
}
