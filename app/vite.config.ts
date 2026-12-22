import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Port fixe : Tauri ouvre la fenêtre sur cette adresse en développement.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // Le cœur git vit à la racine du dépôt (../core), partagé avec le mod et la commande en ligne.
    fs: { allow: ['..'] },
    watch: { ignored: ['**/src-tauri/**'] },
  },
})
