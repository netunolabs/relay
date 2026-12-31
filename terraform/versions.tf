terraform {
  # 1.9 is the first version where the validation of a variable can read another.
  required_version = ">= 1.9"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = ">= 5.30.0, < 6.0.0"
    }
  }
}
