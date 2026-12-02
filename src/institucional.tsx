import React from "react"
import ReactDOM from "react-dom/client"
import PublicPages, { getPublicPage } from "./components/PublicPages"
import "./index.css"

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <PublicPages page={getPublicPage(window.location.pathname)} />
  </React.StrictMode>,
)
