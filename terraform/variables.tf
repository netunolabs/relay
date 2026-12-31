variable "account_id" {
  description = "The id of the Cloudflare account that has the Worker."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "The account_id is 32 letters and numbers, as the Cloudflare dashboard shows it."
  }
}

variable "worker" {
  description = "The name of the Worker: `name` in netuno-relay.json."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$", var.worker))
    error_message = "The worker is `name` in netuno-relay.json: lowercase letters, numbers and hyphens, up to 63."
  }
}

variable "zone_id" {
  description = "The id of the domain's zone. Only the domain and the rule per IP use it."
  type        = string
  default     = null
  validation {
    condition     = var.zone_id != null || (var.hostname == null && var.joins_per_ip == null)
    error_message = "The hostname and joins_per_ip belong to a zone: set zone_id too."
  }
}

variable "hostname" {
  description = "The domain of the relay, in a zone of the account. Without it, the relay stays on workers.dev."
  type        = string
  default     = null
  validation {
    condition     = var.hostname == null || can(regex("^[a-z0-9-]+(\\.[a-z0-9-]+)+$", var.hostname))
    error_message = "The hostname is only the name, without https:// or a slash, like relay.acme.com."
  }
}

variable "joins_per_ip" {
  description = "How many times an IP may try to enter a room every 10 s. Without it, there is no rule."
  type        = number
  default     = null
  validation {
    condition     = var.joins_per_ip == null || try(var.joins_per_ip >= 1 && floor(var.joins_per_ip) == var.joins_per_ip, false)
    error_message = "The joins_per_ip is a whole number above zero. A whole office can share a single IP."
  }
}

variable "alert_email" {
  description = "Who gets the two alerts. Without it, there are no alerts."
  type        = string
  default     = null
  validation {
    condition     = var.alert_email == null || can(regex("^[^@ ]+@[^@ ]+$", var.alert_email))
    error_message = "The alert_email is an e-mail address, like team@acme.com."
  }
}

variable "description" {
  description = "What the Cloudflare dashboard shows in the alerts: where they come from."
  type        = string
  default     = "Terraform: the relay module"
  nullable    = false
}
