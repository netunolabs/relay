# Plans with a mock provider and no credentials: what each variable turns on, and what validation refuses.

mock_provider "cloudflare" {
  override_during = plan
}

variables {
  account_id = "11111111111111111111111111111111"
  worker     = "relay"
}

run "everything" {
  command = plan
  variables {
    zone_id      = "00000000000000000000000000000000"
    hostname     = "relay.acme.com"
    joins_per_ip = 300
    alert_email  = "team@acme.com"
  }

  assert {
    condition     = output.url == "https://relay.acme.com" && output.domain.service == "relay"
    error_message = "The domain must point to the Worker."
  }

  # `contains` would also match `/internal/rooms/`, which the app's server calls from a single IP.
  assert {
    condition     = one(output.rate_limit.rules).expression == "starts_with(http.request.uri.path, \"/rooms/\")"
    error_message = "The rule per IP must only count attempts to enter a room."
  }

  assert {
    condition = (
      one(output.rate_limit.rules).ratelimit.requests_per_period == 300 &&
      one(output.rate_limit.rules).ratelimit.period == 10 &&
      one(output.rate_limit.rules).ratelimit.mitigation_timeout == 10
    )
    error_message = "The Free plan only accepts a rule that counts for 10 s and blocks for 10 s."
  }

  assert {
    condition     = { for key, alert in output.alerts : key => alert.name } == { errors = "relay-errors", delivery-late = "relay-delivery-late" }
    error_message = "There must be an alert for errors and one for late deliveries, with the name of the Worker in front."
  }

  assert {
    condition     = alltrue([for alert in output.alerts : one(alert.mechanisms.email).id == "team@acme.com" && alert.enabled])
    error_message = "Both alerts must go to alert_email."
  }

  # Cloudflare refuses a query that ends in a semicolon, or has no start of the period.
  assert {
    condition = alltrue([
      for alert in output.alerts :
      startswith(one(alert.filters.selectors), "SELECT COUNT(*) AS value FROM logs.workersLogs WHERE accountTag = '11111111111111111111111111111111' AND scriptName = 'relay'") &&
      strcontains(one(alert.filters.selectors), "timestamp >= NOW() - INTERVAL '${trimsuffix(one(alert.filters.alert_trigger_preferences_short_window), "m")}' MINUTE") &&
      !endswith(one(alert.filters.selectors), ";")
    ])
    error_message = "Each alert must count the relay's logs in its own period."
  }

  assert {
    condition     = strcontains(one(output.alerts["errors"].filters.selectors), "error != 'Durable Object reset because its code was updated.'")
    error_message = "A room that restarts in a deploy is not an error."
  }
}

run "nothing_by_default" {
  command = plan

  assert {
    condition     = output.url == null && output.domain == null && output.rate_limit == null && length(output.alerts) == 0
    error_message = "With only the account and the Worker, the module must create nothing."
  }
}

# Another rate limit rule in the zone may have an owner: creating this one would remove it.
run "domain_without_the_rule" {
  command = plan
  variables {
    zone_id  = "00000000000000000000000000000000"
    hostname = "relay.acme.com"
  }

  assert {
    condition     = output.domain != null && output.rate_limit == null && length(output.alerts) == 0
    error_message = "The domain must not bring the rule per IP or the alerts."
  }
}

run "rule_without_the_domain" {
  command = plan
  variables {
    zone_id      = "00000000000000000000000000000000"
    joins_per_ip = 60
  }

  assert {
    condition     = output.rate_limit != null && output.domain == null && length(output.alerts) == 0
    error_message = "The rule per IP must not bring the domain or the alerts."
  }
}

run "alerts_on_workers_dev" {
  command = plan
  variables {
    alert_email = "team@acme.com"
  }

  assert {
    condition     = length(output.alerts) == 2 && output.domain == null && output.rate_limit == null
    error_message = "The alerts must not need a zone."
  }
}

run "refuses_a_domain_without_a_zone" {
  command = plan
  variables {
    hostname = "relay.acme.com"
  }
  expect_failures = [var.zone_id]
}

run "refuses_a_rule_without_a_zone" {
  command = plan
  variables {
    joins_per_ip = 300
  }
  expect_failures = [var.zone_id]
}

run "refuses_an_address_as_the_hostname" {
  command = plan
  variables {
    zone_id  = "00000000000000000000000000000000"
    hostname = "https://relay.acme.com"
  }
  expect_failures = [var.hostname]
}

run "refuses_a_rule_that_blocks_everyone" {
  command = plan
  variables {
    zone_id      = "00000000000000000000000000000000"
    joins_per_ip = 0
  }
  expect_failures = [var.joins_per_ip]
}

run "refuses_what_is_not_a_worker_an_account_or_an_email" {
  command = plan
  variables {
    account_id  = "acme"
    worker      = "Relay"
    alert_email = "team"
  }
  expect_failures = [var.account_id, var.worker, var.alert_email]
}
