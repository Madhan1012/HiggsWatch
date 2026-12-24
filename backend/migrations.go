package higgswatch

import "embed"

// MigrationsFS embeds all SQL migration files under backend/migrations/.
//
//go:embed migrations/*.sql
var MigrationsFS embed.FS
