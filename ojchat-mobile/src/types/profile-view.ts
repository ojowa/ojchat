export interface ProfileViewer {
  id: string;
  userId: string;
  fullName: string;
  avatar?: string;
  viewedAt: string;
  isRead: boolean;
}

export interface ProfileViewersResponse {
  viewers?: ProfileViewer[];
}

export interface ProfileViewersResponseMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ProfileViewersResponseWithMeta {
  viewers: ProfileViewer[];
  meta: ProfileViewersResponseMeta;
}
