import { Link } from "@tanstack/react-router";
import { FilmIcon } from "lucide-react";
import EmptyState from "../components/EmptyState";

export default function NotFound() {
  return (
    <div className="px-4 pt-20">
      <EmptyState
        icon={<FilmIcon className="h-6 w-6" />}
        title="This reel is missing"
        body="The page you were looking for is not in the collection."
        action={
          <Link
            to="/"
            className="glass accent-glow inline-flex rounded-full px-5 py-2.5 text-sm text-accent transition hover:text-ink"
          >
            Back to the lobby
          </Link>
        }
      />
    </div>
  );
}
