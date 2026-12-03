import { SmartShuffleController } from './controller';

declare global {
  interface Window {
    __ytmSmartShuffleControllerStarted?: boolean;
  }
}

if (!window.__ytmSmartShuffleControllerStarted) {
  window.__ytmSmartShuffleControllerStarted = true;
  const controller = new SmartShuffleController();
  controller.start();
}
