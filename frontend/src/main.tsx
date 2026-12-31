import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { AudioPlayerProvider } from './contexts/AudioPlayerContext.tsx';
import { UpstreamStatusProvider } from './contexts/UpstreamStatusContext.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <UpstreamStatusProvider>
    <AudioPlayerProvider>
      <App />
    </AudioPlayerProvider>
  </UpstreamStatusProvider>
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
