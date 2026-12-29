import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { OrbitUIProvider } from '../../../src/components/ui/OrbitUIProvider';
import { MiniAppFunctionsDialog } from '../../../src/pages/hub/MiniAppFunctionsDialog';
import { orbitServerApi } from '../../../src/services/orbitServerApi';

const target = { appId: 'studio-room', appName: '协作空间', versionId: 'v1', versionLabel: '1.2.0', canManage: true };
const sources = {
  'lobby.ts': `// 按可用席位筛选房间
interface Room {
  name: string;
  seats: number;
}

export function available(rooms: Room[], count = 2) {
  return rooms.filter(room => room.seats >= count);
}

export const rooms: Room[] = [
${Array.from({ length: 300 }, (_, i) => `  { name: "研讨室 ${i + 1}", seats: ${i % 8 + 1} },`).join('\n')}
];
export const banner = "${'welcome '.repeat(60)}end";\n`,
  'format.js': '/* 第一行\r\n第二行 */\r\n\tconst label = "<img src=x>";\r\n',
  'config.json': '{\n  "open": true,\n  "seats": 8\n}',
  'engine.wasm': null,
};
orbitServerApi.getMiniAppFunctionsSource = async (appId, versionId) => ({
  appId, versionId, hasFunctions: true, routes: ['lobby'], timeoutMs: 8000, allowStreaming: true,
  files: Object.entries(sources).map(([path, source]) => ({
    path, source, isBinary: source === null, sizeBytes: source === null ? 1024 : new Blob([source]).size,
  })),
});
orbitServerApi.listMiniAppSecrets = async () => [];
orbitServerApi.listMiniAppFnLogs = async () => [];

const root = createRoot(document.getElementById('root'));
function render(theme) {
  document.documentElement.dataset.theme = theme;
  root.render(<OrbitUIProvider colorScheme={theme}>
    <main><MiniAppFunctionsDialog target={target} onClose={() => {}} /></main>
  </OrbitUIProvider>);
}
window.fixture = { sources, render };
render('light');
