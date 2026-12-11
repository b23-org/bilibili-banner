import { render } from "preact";
import "../styles/global.css";
import { HomeApp } from "./HomeApp";

render(<HomeApp />, document.getElementById("app")!);
