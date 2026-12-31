import { need } from "./env.ts"
import { haunt } from "./haunt.ts"

haunt(need("GHOST_NAME"), need("GHOST_SESSION"))
