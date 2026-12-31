import type { ChaosAsk } from "../inspect/protocol.ts"

/** Each button on the screen. `immediate` is `deploy` with `immediate: true`. */
export type Trouble = Exclude<ChaosAsk["do"], "clear"> | "immediate"

export interface TroubleText {
  name: string
  /** What it does here. The command's help shows only the first sentence. */
  does: string
  /** What it is in the cloud. */
  cloud: string
  /** How it differs from the cloud. The screen always shows it: a button must not promise more. */
  unlike: string
}

/** What each fault does, and what it does not imitate. Nothing from Node: the screen imports it. */
export const CATALOG: Readonly<Record<Trouble, TroubleText>> = {
  hibernate: {
    name: "Hibernate",
    does: "Unloads the room from memory, with its connections open. The next message wakes it.",
    cloud: "What happens after about 10 s of silence.",
    unlike:
      "Here it does not wait for the 10 s. In the middle of a delivery or of an agent's answer, it sleeps when that ends.",
  },
  crash: {
    name: "Crash the room",
    does: "The room crashes in the middle of its work. Everyone loses the connection and comes back.",
    cloud: "A failure of the machine it runs on.",
    unlike:
      "Here it comes back on the same machine, within milliseconds. In the cloud it can start on another one, and take longer.",
  },
  cool: {
    name: "Cool down",
    does: "Waits for what is left to deliver, deletes the room's copy and loads it again from whoever keeps it.",
    cloud: "An empty room, when its time runs out.",
    unlike:
      "In the cloud this only happens with nobody inside. Here the people in the room are dropped, wait at the door and come back right after.",
  },
  deploy: {
    name: "Regular deploy",
    does: "Hibernates every room, and drops nobody.",
    cloud: "The deploy that changes the code of each room when it hibernates.",
    unlike:
      "The code does not change: the room wakes with the same one. And here they all sleep at once, instead of each at its own time.",
  },
  immediate: {
    name: "Immediate deploy",
    does: "Restarts the whole relay. Everyone is dropped and comes back.",
    cloud: "A deploy with `--immediate`.",
    unlike:
      "The code does not change, and every room restarts at the same instant. In the cloud, each one restarts when the new code reaches it.",
  },
  alarm: {
    name: "Alarm",
    does: "The next alarm of the room does not fire, fires late, or fires now. Without it, the delivery waits until someone talks to the room.",
    cloud:
      "The workerd flaw that loses an alarm, and the delay of up to one minute that Cloudflare allows for.",
    unlike:
      "The room hibernates twice around that time: this is how an alarm is changed from outside. The characters it has not saved yet come back from the tabs, and schedule another one. And hurrying the alarm fires it now, while in the cloud it is early by one millisecond at most.",
  },
  cut: {
    name: "Cut",
    does: "Drops a tab's TCP connection, without a close frame. With a time limit, the tab cannot come back until it ends.",
    cloud: "The network going down.",
    unlike:
      "Here the room notices at once that the tab left. When the network really disappears, it only notices minutes later: to see that, use Freeze. With a time limit, the other tabs of the same person are dropped too.",
  },
  freeze: {
    name: "Freeze",
    does: "Nothing gets through a tab any more, in either direction, and the connection stays open. When it ends, what was waiting arrives in order.",
    cloud: "A phone that went to sleep.",
    unlike:
      "The tab keeps running: it notices the silence and opens another connection. On a phone that went to sleep, the app stops too.",
  },
  latency: {
    name: "Latency",
    does: "Delays what goes through a tab, in both directions, with jitter.",
    cloud: "The distance to the room.",
    unlike:
      "Only the room connection is delayed: the ticket and the other requests of the app are not. And it is only distance: the bandwidth is the same, and nothing is lost on the way.",
  },
  api: {
    name: "API",
    does: "A call from the room fails, takes long, or is lost after the API saves.",
    cloud: "The API is down.",
    unlike:
      "The room is the one that sees the fault. The API does not know: when a call fails, the request never reaches it. With a delay of 15 s it does not either, because the room gives up first: only turn waits longer. In embedded mode, only the agent is called.",
  },
}

/** What no button imitates. */
export const NOT_HERE =
  "Changing the code without dropping anyone, the 128 MB per room and the CPU limit do not exist on this computer."
