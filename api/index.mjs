// Punto de entrada para Vercel: la app Express se importa sin abrir puerto.
import { app } from '../server/index.mjs';

export default function handler(req, res) {
  app(req, res);
}
