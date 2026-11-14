// src/enums/album-review-status.enum.ts
export enum AlbumReviewStatus {
  NONE = 'none',         // 未进入评审流程（新建，或只归档了已过审图片）
  PENDING = 'pending',   // 含待审图片或举报已核实，等待审核员整集评审
  APPROVED = 'approved', // 评审通过
  REJECTED = 'rejected', // 评审未通过，需要所有者重新提交
}
