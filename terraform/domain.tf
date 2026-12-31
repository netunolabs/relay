# Run `relay deploy` first: the Worker must exist. The domain creates its own DNS record, and
# fails if a cloudflare_dns_record has the same name.
resource "cloudflare_workers_custom_domain" "this" {
  count = var.hostname == null ? 0 : 1

  account_id = var.account_id
  zone_id    = var.zone_id
  hostname   = var.hostname
  service    = var.worker
}
