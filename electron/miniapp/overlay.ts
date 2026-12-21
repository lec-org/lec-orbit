import { BrowserWindow, screen, type WebContentsView } from 'electron';
import { fitOverlay, overlayCommand, dockBounds, type DockEdge } from './overlayGeometry';

export function createOverlay(view: WebContentsView, width: number, height: number) {
  overlayCommand.parse({ action: 'resize', width, height });
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const win = new BrowserWindow({
    ...fitOverlay({ x: area.x + area.width - width - 16, y: area.y + area.height - height - 16, width, height }, area).bounds,
    frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, show: false,
    resizable: false, maximizable: false, fullscreenable: false, hasShadow: false,
  });
  view.setBackgroundColor('#00000000');
  win.contentView.addChildView(view);
  const layout = () => {
    const [width, height] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  layout();
  win.on('resize', layout);
  win.showInactive();

  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  let edge: DockEdge | undefined;
  let tucked = false;
  let size = { width, height };
  const reposition = () => {
    const bounds = win.getBounds();
    win.setBounds(dockBounds({ ...bounds, ...size }, screen.getDisplayMatching(bounds).workArea, edge, tucked));
    layout();
  };
  screen.on('display-removed', reposition);
  screen.on('display-metrics-changed', reposition);
  win.once('closed', () => {
    stop();
    screen.off('display-removed', reposition);
    screen.off('display-metrics-changed', reposition);
  });
  view.webContents.on('did-start-loading', () => {
    stop();
    if (!win.isDestroyed()) {
      win.setIgnoreMouseEvents(false);
      if (edge || tucked) {
        edge = undefined;
        tucked = false;
        size = { width, height };
        reposition();
      }
    }
  });

  function dispatch(raw: unknown) {
    const command = overlayCommand.parse(raw);
    if (win.isDestroyed()) throw new Error('悬浮窗口已关闭');
    if (command.action === 'setClickThrough') {
      win.setIgnoreMouseEvents(command.ignore, { forward: true });
      return;
    }
    stop();
    const bounds = win.getBounds();
    switch (command.action) {
      case 'startDrag': {
        if (tucked) throw new Error('请先展开贴边窗口');
        edge = undefined;
        const start = screen.getCursorScreenPoint();
        const deadline = Date.now() + 30000;
        timer = setInterval(() => {
          if (win.isDestroyed() || Date.now() > deadline) return stop();
          const cursor = screen.getCursorScreenPoint();
          const next = { ...bounds, x: bounds.x + cursor.x - start.x, y: bounds.y + cursor.y - start.y };
          win.setBounds(fitOverlay(next, screen.getDisplayNearestPoint(cursor).workArea).bounds);
        }, 16);
        return;
      }
      case 'endDrag': return;
      case 'snapToEdge': {
        edge = fitOverlay(bounds, screen.getDisplayMatching(bounds).workArea).edge;
        reposition();
        return edge;
      }
      case 'setTucked':
        if (command.tucked && !edge) throw new Error('请先贴边');
        tucked = command.tucked;
        reposition();
        return;
      case 'resize':
        size = { width: command.width, height: command.height };
        tucked = false;
        reposition();
    }
  }
  return { win, dispatch };
}
