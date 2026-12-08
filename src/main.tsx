import React, { lazy, Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import AuthGate from './auth/AuthGate'
import AppErrorBoundary from './components/AppErrorBoundary'
import './index.css'

const App = lazy(() => import('./App'))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <AuthGate>
        <Suspense fallback={<p className="p-6 text-sm" role="status">Carregando sistema…</p>}>
          <App />
        </Suspense>
      </AuthGate>
    </AppErrorBoundary>
  </React.StrictMode>,
)
