"use client";

import { useState, useEffect } from "react";
import { Eye, User, Clock, Image as ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Loading } from "@/components/shared/loading";
import { EmptyState } from "@/components/shared/empty-state";
import { Pagination } from "@/components/shared/pagination";
import { ErrorBanner } from "@/components/shared/error-banner";
import { api, formatApiError } from "@/lib/api";

interface ProfileViewer {
  id: string;
  viewerId: string;
  viewerName: string;
  viewerAvatar?: string;
  viewedAt: string;
  profileId: string;
}

interface ProfileViewersResponse {
  viewers: ProfileViewer[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export default function ProfileViewersPage() {
  const [viewers, setViewers] = useState<ProfileViewer[]>([]);
  const [meta, setMeta] = useState<{ page: number; limit: number; total: number; totalPages: number; hasMore: boolean }>({
    page: 1,
    limit: 50,
    total: 0,
    totalPages: 0,
    hasMore: false,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [viewerIdFilter, setViewerIdFilter] = useState("");

  const fetchViewers = (page = 1) => {
    setLoading(true);
    setError(null);
    api
      .get<{ viewers: ProfileViewer[]; meta: typeof meta }>("/admin/profile-viewers", {
        page,
        limit: 50,
        viewerId: viewerIdFilter || undefined,
      })
      .then((res) => {
        const m = res?.meta || { page: 1, limit: 50, total: 0, totalPages: 0 };
        setViewers(res?.viewers || []);
        setMeta({ ...m, hasMore: m.page < m.totalPages });
      })
      .catch(setError)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchViewers();
  }, [viewerIdFilter]);

  const formatDate = (d: string) => new Date(d).toLocaleString();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
          <Eye className="h-8 w-8" /> Profile Viewers
        </h1>
        <p className="text-muted-foreground">View who has viewed user profiles.</p>
      </div>

      <ErrorBanner error={error} />

      {meta && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Card><CardContent className="p-4">
            <p className="text-sm text-muted-foreground">Total Views</p>
            <p className="text-2xl font-bold">{meta.total}</p>
          </CardContent></Card>
          <Card><CardContent className="p-4">
            <p className="text-sm text-muted-foreground">Total Viewers</p>
            <p className="text-2xl font-bold">{new Set(viewers.map(v => v.viewerId)).size}</p>
          </CardContent></Card>
          <Card><CardContent className="p-4">
            <p className="text-sm text-muted-foreground">Unique Viewed</p>
            <p className="text-2xl font-bold">{new Set(viewers.map(v => v.profileId)).size}</p>
          </CardContent></Card>
          <Card><CardContent className="p-4">
            <p className="text-sm text-muted-foreground">Today</p>
            <p className="text-2xl font-bold text-primary">
              {viewers.filter((v) => new Date(v.viewedAt).toDateString() === new Date().toDateString()).length}
            </p>
          </CardContent></Card>
        </div>
      )}

      <div className="flex gap-3">
        <Input
          placeholder="Filter by viewer user ID..."
          value={viewerIdFilter}
          onChange={(e) => setViewerIdFilter(e.target.value)}
          className="max-w-sm"
        />
        <Button variant="outline" onClick={() => { setViewerIdFilter(""); }}>
          Clear
        </Button>
      </div>

      {loading ? <Loading /> : error ? null : viewers.length === 0 ? (
        <EmptyState title="No profile views" description="No profile views found." />
      ) : (
        <>
          <div className="grid gap-4">
            {viewers.map((v) => (
              <Card key={v.id}>
                <CardContent className="p-4">
                  <div className="flex items-start gap-4">
                    <div className="flex-shrink-0">
                      {v.viewerAvatar ? (
                        <img src={v.viewerAvatar} alt="" className="h-20 w-20 rounded-lg object-cover" />
                      ) : (
                        <div className="h-20 w-20 rounded-lg bg-muted flex items-center justify-center">
                          <User className="h-8 w-8 text-muted-foreground" />
                        </div>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="font-medium">{v.viewerName}</span>
                        <span className="text-xs text-muted-foreground">{v.viewerId}</span>
                      </div>
                      <p className="text-sm text-muted-foreground mb-1">Viewed profile {v.profileId}</p>
                      <div className="flex items-center gap-4 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1"><Eye className="h-3 w-3" /> Viewed</span>
                        <span className="flex items-center gap-1"><Clock className="h-3 w-3" /> {formatDate(v.viewedAt)}</span>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
          <Pagination meta={meta} onPageChange={fetchViewers} />
        </>
      )}
    </div>
  );
}
