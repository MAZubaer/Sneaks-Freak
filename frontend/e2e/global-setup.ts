import { applySchema } from './support/db.ts'

// Stops the run if TEST_DATABASE_URL is missing or is the main database,
// and applies db/schema.sql to the test database.
export default function globalSetup() {
  applySchema()
}
