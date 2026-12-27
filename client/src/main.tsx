import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';
import { registerWorker } from './services/push';

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
void registerWorker();
