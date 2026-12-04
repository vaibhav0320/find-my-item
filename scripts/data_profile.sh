# Shell helper: point FMI_* at production, staging, or throwaway E2E paths.
# Usage:  . scripts/data_profile.sh && fmi_apply_data_profile staging /path/to/repo

fmi_apply_data_profile() {
  local profile="${1:-}"
  local root="${2:-}"
  local tmp="${3:-}"
  if [ -z "$profile" ] || [ -z "$root" ]; then
    echo "fmi_apply_data_profile: profile and repo root required" >&2
    return 1
  fi

  case "$profile" in
    prod|production)
      export FMI_DATABASE_URL="sqlite:///$root/backend/data/app.db"
      export FMI_MEDIA_DIR="$root/backend/media"
      ;;
    staging|stage)
      export FMI_DATABASE_URL="sqlite:///$root/backend/data/staging.db"
      export FMI_MEDIA_DIR="$root/backend/data/staging-media"
      ;;
    e2e)
      if [ -z "$tmp" ]; then
        echo "fmi_apply_data_profile e2e: temp directory required" >&2
        return 1
      fi
      export FMI_DATABASE_URL="sqlite:///$tmp/e2e.db"
      export FMI_MEDIA_DIR="$tmp/media"
      ;;
    *)
      echo "Unknown data profile: $profile (use prod, staging, or e2e)" >&2
      return 1
      ;;
  esac

  export FMI_DATA_PROFILE="$profile"
}

fmi_ensure_data_dirs() {
  mkdir -p "$FMI_MEDIA_DIR"
  local db_file="${FMI_DATABASE_URL#sqlite:///}"
  mkdir -p "$(dirname "$db_file")"
}