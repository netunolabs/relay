output "url" {
  description = "The URL of the relay, for `url` in netuno-relay.json. Null without hostname."
  value       = one([for domain in cloudflare_workers_custom_domain.this : "https://${domain.hostname}"])
}

output "domain" {
  description = "The domain of the Worker. Null without hostname."
  # The whole resource would carry `environment`, which is deprecated and warns in every plan.
  value = one([
    for domain in cloudflare_workers_custom_domain.this : {
      id         = domain.id
      account_id = domain.account_id
      zone_id    = domain.zone_id
      hostname   = domain.hostname
      service    = domain.service
    }
  ])
}

output "rate_limit" {
  description = "The ruleset with the rule per IP. Null without joins_per_ip."
  value       = one(cloudflare_ruleset.joins)
}

output "alerts" {
  description = "The alerts, by short name: `errors` and `delivery-late`."
  value       = cloudflare_notification_policy.alerts
}
