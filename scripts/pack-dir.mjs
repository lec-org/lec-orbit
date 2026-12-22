// 通过 Node 启动打包器，在 Windows 和 macOS 上统一禁用自动查找签名证书。
process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
process.argv.push('--dir');
await import('electron-builder/cli.js');
