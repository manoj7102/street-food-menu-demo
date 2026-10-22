import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import Addresses from "./Addresses.jsx";
import Admin from "./Admin.jsx";
import Login from "./Login.jsx";
import { registerPwa } from "./register-pwa.js";
import "./styles.css";

void registerPwa();

const root = createRoot(document.getElementById("root"));
const path = window.location.pathname.replace(/\/+$/, "") || "/";
root.render(path.endsWith("/login.html") ? <Login /> : path.endsWith("/addresses.html") ? <Addresses /> : path === "/admin" ? <Admin /> : <App />);
