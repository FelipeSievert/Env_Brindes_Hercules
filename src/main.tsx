import React, { lazy, Suspense, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import ReactDOM from 'react-dom/client'
import AuthGate from './auth/AuthGate'
import AppErrorBoundary from './components/AppErrorBoundary'
import './index.css'

const App = lazy(() => import('./App'))
const publicHome = document.getElementById('public-home')
const workspace = document.getElementById('app-workspace')

function AuthenticatedWorkspace() {
  useLayoutEffect(() => {
    if (!publicHome || !workspace) return

    publicHome.hidden = true
    workspace.hidden = false
    return () => {
      workspace.hidden = true
      publicHome.hidden = false
    }
  }, [])

  return workspace ? createPortal(<App />, workspace) : <App />
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <AuthGate embedded={Boolean(publicHome)}>
        <Suspense fallback={<p className="p-6 text-sm" role="status">Carregando sistema…</p>}>
          <AuthenticatedWorkspace />
        </Suspense>
      </AuthGate>
    </AppErrorBoundary>
  </React.StrictMode>,
)
