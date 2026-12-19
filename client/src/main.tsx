import { StrictMode } from 'react'; import { createRoot } from 'react-dom/client'; import { BrowserRouter } from 'react-router-dom'; import './index.css'; import App from './App'; import { AuthProvider } from './auth'; import { ToastProvider } from './toast'; import { usePrintLight } from './fx';
function Root() { usePrintLight(); return <AuthProvider><ToastProvider><App /></ToastProvider></AuthProvider>; }
createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><Root /></BrowserRouter></StrictMode>);
