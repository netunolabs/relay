const STATUS = {
  validation: 400,
  unauthenticated: 401,
  not_found: 404,
} as const

/** The client reads the `code`: the status alone does not say enough. */
export const refuse = (code: keyof typeof STATUS): Response =>
  Response.json({ code }, { status: STATUS[code] })
