import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'
if (window.top === window.self) createRoot(document.querySelector('#root')!).render(<App />)
else document.body.textContent = '请在独立窗口打开 Relaydesk。'
