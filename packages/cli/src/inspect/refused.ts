/** A request from the screen that cannot be answered, with the sentence it shows. */
export class Refused extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export const badRequest = (message: string) =>
  new Refused(400, "bad_request", message)

export const notFound = (message: string) =>
  new Refused(404, "not_found", message)
