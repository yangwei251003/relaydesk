import { createRoot } from 'react-dom/client'
import { Workspaces } from './Workspaces'
import './styles.css'
if (window.top === window.self) createRoot(document.querySelector('#root')!).render(<Workspaces />)
else document.body.textContent = '请在独立窗口打开 Relaydesk。'
