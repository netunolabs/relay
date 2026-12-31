# A zone has a single ruleset per phase, and this resource owns every rule in it. The Free plan
# accepts one rule, which counts for 10 s and blocks for 10 s.
resource "cloudflare_ruleset" "joins" {
  count = var.joins_per_ip == null ? 0 : 1

  zone_id = var.zone_id
  name    = "default"
  kind    = "zone"
  phase   = "http_ratelimit"

  rules = [{
    ref         = "room_join_by_ip"
    description = "Attempts to enter a room, per IP"
    # Your app's server calls `/internal/rooms/` from a single IP: `contains` would block it.
    expression = "starts_with(http.request.uri.path, \"/rooms/\")"
    action     = "block"
    enabled    = true
    ratelimit = {
      characteristics     = ["cf.colo.id", "ip.src"]
      period              = 10
      requests_per_period = var.joins_per_ip
      mitigation_timeout  = 10
      requests_to_origin  = false
    }
  }]
}
