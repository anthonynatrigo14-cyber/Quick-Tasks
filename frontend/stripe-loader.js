import { loadConnectAndInitialize } from "@stripe/connect-js/pure";
import { loadStripe } from "@stripe/stripe-js/pure";

window.QuickTasksStripe = { loadConnectAndInitialize, loadStripe };
