# `relay alerts` creates the same two, with these names and queries: a change here goes there too.
locals {
  logs = join(" ", [
    "SELECT COUNT(*) AS value FROM logs.workersLogs",
    "WHERE accountTag = '${var.account_id}'",
    "AND scriptName = '${var.worker}' AND logType = 'cf-worker'",
  ])

  alerts = {
    # A room that restarts in a deploy is also logged as an error, and nothing is broken.
    errors = {
      minutes = 5
      when    = "level = 'error' AND error != 'Durable Object reset because its code was updated.'"
    }
    delivery-late = {
      minutes = 10
      when    = "attributes['ev'] = 'outbox-late'"
    }
  }
}

resource "cloudflare_notification_policy" "alerts" {
  for_each = var.alert_email == null ? {} : local.alerts

  account_id  = var.account_id
  name        = "${var.worker}-${each.key}"
  description = var.description
  alert_type  = "custom_analytics"
  enabled     = true

  filters = {
    source = ["sql_api"]
    selectors = [
      "${local.logs} AND timestamp >= NOW() - INTERVAL '${each.value.minutes}' MINUTE AND ${each.value.when}",
    ]
    alert_trigger_preferences              = ["threshold"]
    alert_trigger_preferences_operator     = [">"]
    alert_trigger_preferences_value        = ["0"]
    alert_trigger_preferences_short_window = ["${each.value.minutes}m"]
    execution_interval                     = ["1m"]
  }

  mechanisms = { email = [{ id = var.alert_email }] }
}
