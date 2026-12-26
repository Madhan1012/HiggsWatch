import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { AudioPlayerProvider } from './contexts/AudioPlayerContext.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <AudioPlayerProvider>
    <App />
  </AudioPlayerProvider>
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
