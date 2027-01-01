import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import './index.css'
import { applyTheme, storedTheme } from './theme'
import ConnectionNotice from './components/ConnectionNotice'
import SignedIn from './components/SignedIn'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'
import Settings from './pages/Settings'
import RunnerRecord from './pages/RunnerRecord'
import Spend from './pages/Spend'

// Said again here: where a proxy's policy forbids the line in index.html, the choice is still applied before the first drawing of the app.
applyTheme(storedTheme())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConnectionNotice />
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<SignedIn />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/spend" element={<Spend />} />
          <Route path="/runners/:id" element={<RunnerRecord />} />
        </Route>
      </Routes>
    </BrowserRouter>
  </StrictMode>
)
